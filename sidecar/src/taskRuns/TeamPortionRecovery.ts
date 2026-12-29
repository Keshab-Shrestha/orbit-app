import { desktopRouting } from "../agents/SpecialistRouting.ts";
import * as Clock from "effect/Clock";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ProviderInstanceId, MessageId, type RunId, type TaskRun } from "@orbit/contracts";
import { randomUuidV4 } from "@orbit/provider-core/server/randomUuid";
import { derive } from "@orbit/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { TaskRunService } from "./TaskRunService.ts";

export function diagnoseFailure(message: string) {
  if (/quota|credits?|billing|payment required|usage limit|rate.limit|\b429\b/i.test(message))
    return "Provider limit reached. Check credits or the reset time before retrying. Switching providers requires your choice.";
  if (/unauthori[sz]ed|authentication|invalid api key|sign in|\b40[13]\b/i.test(message))
    return "The provider refused access. Check the connection and sign in before resuming.";
  if (/permission|denied|approval|cancelled|canceled|stopped by|rejected|invalid request/i.test(message))
    return "Review the requested access or rejected operation in the assignment chat before continuing.";
  if (/\b(?:ECONNRESET|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH)\b|(?:HTTP|status(?: code)?)[: ]+(?:502|503|504)\b|provider (?:event stream closed unexpectedly|temporarily unavailable)|network connection was lost/i.test(message))
    return "transient";
  return "The assignment failed. Check the provider response in its chat before resuming.";
}

// Never enqueue a new inference just to see whether the original adapter is back.

// Scope throttling to the profile. A short durable reservation also prevents a
// second coordinator from probing the same provider during a health check.
export const reserveProviderProbe = Effect.fn("Recovery.reserveProviderProbe")(function*(
  sql:SqlClient.SqlClient, provider:string, now:number,
){
  yield* sql`CREATE TABLE IF NOT EXISTS mac_provider_probe(
    provider TEXT PRIMARY KEY, next_check INTEGER NOT NULL)`;
  const claimed=yield* sql`INSERT INTO mac_provider_probe(provider,next_check)
    VALUES(${provider},${now+30000}) ON CONFLICT(provider) DO UPDATE SET
    next_check=excluded.next_check WHERE mac_provider_probe.next_check<=${now}
    RETURNING provider`;
  if(claimed.length)return null;
  const [row]=yield* sql<{next_check:number}>`SELECT next_check FROM mac_provider_probe WHERE provider=${provider}`;
  return row?.next_check??now+1000;
});
type RecoveryOutcome =
  | { readonly status: "waiting_slot"; readonly reason: string }
  | { readonly status: "waiting_provider"; readonly nextCheck?:number }
  | { readonly status: "unchanged" | "resuming" | "stopped" }
  | { readonly status: "needs_attention"; readonly reason: string };

const needsAttention = (reason: string, lastStep?: string | null): RecoveryOutcome => ({
  status: "needs_attention",
  reason: lastStep ? `${reason} Last completed step: ${lastStep.replace(/\s+/g, " ").trim().slice(0, 160)}` : reason,
});

/** What the saved timeline proves about a run that ended early. */
export const readRunEnd = Effect.fn("TeamPortionRecovery.readRunEnd")(function* (run: TaskRun, source: RunId) {
  const sql = yield* SqlClient.SqlClient;
  const restartSignal = derive.runSignalTurnItem({ runId: source, signal: "server-recovery" });
  const [evidence] = yield* sql<{
    provider: string | null; failure: string | null; possible_action: number; uncertain_write:number; stopped: number; interrupted: number; restarted: number; reserved: number; restart_status: string | null; last_step: string | null;
  }>`
    SELECT
      (SELECT json_extract(payload_json,'$.providerInstanceId') FROM orchestration_v2_projection_runs
        WHERE run_id = ${source} AND thread_id = ${run.threadId}) AS provider,
      (SELECT group_concat(substr(json_extract(payload_json,'$.failure.message'),1,1000),' ')
        FROM orchestration_v2_projection_turn_items WHERE run_id = ${source}
        AND type = 'error' AND status = 'failed') AS failure,
      EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items WHERE run_id = ${source}
        AND type NOT IN ('user_message','assistant_message','reasoning','error','checkpoint','system_notice','run_interrupt_result','notification')
        AND NOT (type = 'command_execution' AND status = 'completed'
          AND turn_item_id LIKE 'turn-item:provider:%:native-item:workspace-preparation%3A%'
          AND coalesce(json_extract(payload_json, '$.input'),'') = 'Preparing workspace'
          AND coalesce(json_extract(payload_json, '$.title'),'') = 'Workspace ready')) AS possible_action,
      EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items WHERE run_id = ${source}
        AND type IN ('dynamic_tool', 'file_change', 'command_execution')
        AND status IN ('pending','running','waiting','cancelled','interrupted','failed')) AS uncertain_write,
      EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items WHERE run_id = ${source}
        AND (type = 'run_interrupt_request' OR (type = 'run_interrupt_result'
          AND json_extract(payload_json, '$.message') = 'Stopped by user'))) AS stopped,
      EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items WHERE run_id = ${source}
        AND type = 'run_interrupt_result') AS interrupted,
      EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ${restartSignal}) AS restarted,
      EXISTS (SELECT 1 FROM team_portion_recovery WHERE task_id = ${run.taskId}
        AND source_run_id = ${source}) AS reserved,
      (SELECT status FROM orchestration_v2_effect_outbox
        WHERE effect_id = ${`effect:restart-continuation:${source}`}) AS restart_status,
      (SELECT CASE type
        WHEN 'assistant_message' THEN 'Saved partial reply'
        WHEN 'file_change' THEN 'Edited ' || json_extract(payload_json, '$.fileName')
        WHEN 'command_execution' THEN substr(json_extract(payload_json, '$.input'), 1, 160) END
        FROM orchestration_v2_projection_turn_items
        WHERE run_id = ${source} AND (
          (type = 'assistant_message' AND json_extract(payload_json,'$.phase')='final_answer'
            AND length(json_extract(payload_json,'$.text')) > 0) OR
          (status = 'completed' AND (type = 'file_change' OR (type = 'command_execution'
            AND coalesce(json_extract(payload_json, '$.exitCode'), 0) = 0
            AND coalesce(json_extract(payload_json, '$.outputIndicatesFailure'), 0) = 0))))
        ORDER BY updated_at DESC, ordinal DESC LIMIT 1) AS last_step
  `;
  return evidence;
});

/** Called for an assignment in an active goal. The task's turn history, never the age of the last update, drives recovery. */
export const recoverTeamPortion = Effect.fn("TeamPortionRecovery.recover")(function* (input: {
  readonly run: TaskRun;
  readonly agentId: string;
  readonly title: string;
  readonly instructions?: string | undefined;
  readonly stillEligible?: Effect.Effect<boolean>;
}) {
  const { run } = input;
  const history = run.history;
  if (!history) return { status: "unchanged" } as const;
  if (!history.available) return needsAttention("The assignment chat is unavailable. Choose how to continue.");
  const source = history.runtimeId;
  if (!source || !history.status || !["interrupted", "cancelled", "failed"].includes(history.status)) {
    return { status: "unchanged" } as const;
  }
  const sql = yield* SqlClient.SqlClient;
  const evidence = yield* readRunEnd(run, source);
  if (!evidence) return needsAttention("Orbit could not verify how this assignment ended.");
  if (evidence.stopped) return { status: "stopped" } as const;
  if (evidence.restart_status === "pending" || evidence.restart_status === "running") {
    return { status: "resuming" } as const;
  }
  const attention = (reason: string) => needsAttention(reason, evidence.last_step);
  if (evidence.uncertain_write)
    return attention("An interrupted command, tool or file edit may have taken effect. Check its result before resuming the same agent.");
  if (desktopRouting && evidence.possible_action)
    return attention("Check prior actions before resuming. Verify the receipt or destination first. Do not repeat a completed action.");
  const diagnosis = diagnoseFailure(evidence.failure ?? "");
  if (history.status === "failed") {
    if (!desktopRouting) return attention("The assignment failed. Review it before resuming with the same agent.");
    if (diagnosis !== "transient") return attention(diagnosis);
    // Losing the stream doesn't prove the provider stopped a tool. Only
    // automatically continue a text turn with no recorded external actions.
    if (evidence.possible_action)
      return attention("Provider disconnected. Check prior actions before resuming with the same agent.");
  }
  if (history.status === "cancelled" && !evidence.restarted) return { status: "stopped" } as const;
  if (run.recovered || history.runtimeIds.length > 1) {
    return attention("The assignment already used its automatic resume. Choose how to continue.");
  }
  if (history.status === "cancelled" && !evidence.reserved) {
    // Only the restart worker can verify saved provider state and the project's restart setting.
    return attention("The server restart interrupted this assignment. Its original session could not resume automatically.");
  }
  if (history.status === "interrupted" && !evidence.interrupted) {
    return attention("Orbit could not confirm the cause of the interruption.");
  }
  if (input.agentId !== run.agentId || !history.checkout) {
    return attention("The original agent or checkout is unavailable.");
  }

  // Claim the single automatic attempt before dispatch. A crash reuses the original
  // message/command IDs; requestChanges also repairs an accepted message missing its run row.
  yield* sql`
    INSERT INTO team_portion_recovery (task_id, source_run_id, status)
    VALUES (${run.taskId}, ${source}, 'reserved') ON CONFLICT(task_id) DO NOTHING
  `;
  const [attempt] = yield* sql<{ source_run_id: string; status: string; reason: string | null }>`
    SELECT source_run_id, status, reason FROM team_portion_recovery WHERE task_id = ${run.taskId}
  `;
  if (!attempt || attempt.source_run_id !== source) {
    return attention("The assignment already used its automatic resume. Choose how to continue.");
  }
  if (attempt.status === "resumed") return { status: "resuming" } as const;
  if (attempt.status === "needs_attention") return attention(attempt.reason ?? "The automatic resume failed.");

  // Keep the retry deadline across restarts. A provider health probe never
  // submits a model request, and cannot consume an assignment slot.
  if (desktopRouting) {
    yield* sql`CREATE TABLE IF NOT EXISTS mac_recovery_claims(
      source TEXT PRIMARY KEY, agent TEXT NOT NULL, owner TEXT, lease_until INTEGER NOT NULL DEFAULT 0,
      next_check INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0)`;
    const firstCheck = diagnosis === "transient" ? (yield* Clock.currentTimeMillis) + 30_000 : 0;
    yield* sql`INSERT OR IGNORE INTO mac_recovery_claims(source,agent,next_check)
      VALUES(${source},${input.agentId},${firstCheck})`;
  }
  if (desktopRouting && diagnosis === "transient") {
    if (!evidence.provider) return attention("The original provider could not be identified.");
    const provider = ProviderInstanceId.make(evidence.provider);
    const now = yield* Clock.currentTimeMillis;
    const [backoff]=yield* sql<{next_check:number;failures:number;agent:string}>`SELECT next_check,failures,agent FROM mac_recovery_claims WHERE source=${source}`;
    if(backoff?.agent!==input.agentId)return attention("Recovery is reserved for another agent.");
    if (backoff.failures >= 8) {
      const reason = "The original provider is still unavailable after eight health checks. Reconnect it or choose another agent.";
      yield* sql`UPDATE team_portion_recovery SET status='needs_attention', reason=${reason}
        WHERE task_id=${run.taskId} AND source_run_id=${source} AND status='reserved'`;
      return attention(reason);
    }
    const nextCheck=backoff?.next_check??0;
    if(nextCheck>now)return {status:"waiting_provider",nextCheck} as const;
    const service = yield* Effect.serviceOption(ProviderRegistry);
    if (service._tag === "None") return attention("Provider health unavailable. Review the assignment before resuming.");
    const waitingUntil=yield* reserveProviderProbe(sql,provider,now);
    if(waitingUntil!==null)return {status:"waiting_provider",nextCheck:waitingUntil} as const;
    const registry = service.value;
    const snapshots = yield* registry.refreshInstance(provider).pipe(
      Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed([]) }),
    );
    const adapter = snapshots.find(row => row.instanceId === provider);
    if (adapter?.auth.status === "unauthenticated") return attention("Sign in to the original provider before resuming this assignment.");
    if (!adapter?.installed || adapter.status !== "ready") {
      const until=now+Math.min(300_000,30_000*2**Math.min(4,backoff?.failures??0));

      yield* sql`UPDATE mac_recovery_claims SET failures=failures+1,next_check=${until} WHERE source=${source}`;
      return {status:"waiting_provider",nextCheck:until} as const;
    }
    yield* sql`DELETE FROM mac_provider_probe WHERE provider=${provider} AND next_check=${now+30000}`;
  }
  const taskRuns = yield* TaskRunService;
  const resume = taskRuns.requestChanges({
    runId: run.id,
    requestId: MessageId.make(`task-run-recovery:${source}`),
    recoverFromRunId: source,
    checkout: history.checkout,
    branch: history.branch,
    taskTitle: input.title,
    feedback: "Continue the interrupted assignment.",
  }, { automaticRecovery: true, instructions: input.instructions });
  const dispatch=Effect.gen(function*(){
  if (input.stillEligible && !(yield* input.stillEligible))
    return attention("The task changed while Orbit was waiting. Check the current assignment before retrying.");
  const result = yield* Effect.result(resume);
  if (result._tag === "Failure") {
    if (result.failure.reason === "concurrency_limit" || result.failure.reason === "workspace_busy") {
      if (input.stillEligible) return {
        status: "waiting_slot",
        reason: result.failure.reason === "workspace_busy" ? "Waiting for the workspace to become available" : "Waiting for an agent slot",
      } as const;
      // Admission never dispatched a message. Keep the same reservation and retry when a slot opens.
      return { status: "resuming" } as const;
    }
    // If the message was accepted before a local write failed, reconcile the existing message
    // with its task row. Leave the reservation in place if the database is still unavailable.
    const [accepted] = yield* sql`
      SELECT 1 FROM orchestration_v2_projection_messages
      WHERE thread_id = ${run.threadId} AND message_id = ${`task-run-recovery:${source}`}
    `;
    if (!accepted) {
      const reason = `The automatic resume could not start. ${result.failure.message}`;
      yield* sql`UPDATE team_portion_recovery SET status = 'needs_attention', reason = ${reason}
        WHERE task_id = ${run.taskId} AND status = 'reserved'`;
      return attention(reason);
    }
    yield* resume;
  }
  yield* sql`UPDATE team_portion_recovery SET status = 'resumed', reason = NULL WHERE task_id = ${run.taskId} AND source_run_id=${source}`;
  return { status: "resuming" } as const;
  });
  if(!desktopRouting)return yield* dispatch;
  const now=yield* Clock.currentTimeMillis;
  const owner=yield* randomUuidV4;
  const claims=yield* sql`UPDATE mac_recovery_claims SET owner=${owner},lease_until=${now+120000}
    WHERE source=${source} AND agent=${input.agentId} AND lease_until<=${now}
    AND EXISTS(SELECT 1 FROM team_portion_recovery WHERE task_id=${run.taskId} AND source_run_id=${source} AND status='reserved')
    RETURNING source`;
  if(!claims.length)return {status:"resuming"} as const;
  return yield* dispatch.pipe(Effect.ensuring(
    sql`UPDATE mac_recovery_claims SET owner=NULL, lease_until=0 WHERE source=${source} AND owner=${owner}`.pipe(Effect.ignore)
  ));
});
