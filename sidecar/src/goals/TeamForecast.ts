import type { Goal, ListGoalsInput, ServerProvider } from "@orbit/contracts";
import type { AgentOutcome } from "@orbit/shared/agentPerformance";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import type * as SqlClient from "effect/sql/SqlClient";
import { executionTiming } from "./ExecutionTiming.ts";
import { category } from "../agents/AgentEvaluation.ts";
import { readRouting, chooseModel } from "../agents/TaskRouting.ts";
import type { TaskRunService } from "../taskRuns/TaskRunService.ts";
import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { macSnapshot } from "../background/MacResources.ts";
import { forecast, quota, providerCheck, sweepOrder } from "./Planning.ts";

function median(values: number[]) {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
}

export function providerNotes(
  rows: readonly AgentOutcome[],
  provider: ServerProvider | undefined,
  model: string,
  now: number,
  delays: number[],
) {
  if (!provider) return [];
  const result: string[] = [];
  const label = provider.instanceId + " · " + model;
  const own = rows
    .filter((r) => r.instance === provider.instanceId && r.requested === model)
    .slice(0, 20);
  const timed = own.flatMap((r) =>
    r.outcome === "completed" && r.durationMs && r.durationMs > 0 ? [r.durationMs] : [],
  );
  if (own.length >= 3)
    result.push(
      label +
        " · " +
        own.filter((r) => r.outcome === "completed").length +
        "/" +
        own.length +
        " similar tasks completed · " +
        own.filter((r) => r.verified).length +
        " verified" +
        (timed.length >= 3
          ? " · median " + Math.max(1, Math.round(median(timed) / 60000)) + " min"
          : ""),
    );
  if (delays.length >= 3)
    result.push(
      "Median time to first provider turn · " +
        Math.round(median(delays) / 1000) +
        " s across " +
        delays.length +
        " recent project runs.",
    );
  const issue = providerCheck(provider, model, now);
  const window = quota(provider, model, now);
  if (issue) result.push(label + " · " + issue);
  else if (window)
    result.push(
      label +
        " · " +
        window.label +
        " · " +
        Math.floor(window.usedPercent) +
        "% used" +
        (window.usedPercent >= 85 ? " · Check remaining usage before a large batch." : ""),
    );
  return result;
}

export const teamForecast = Effect.fn("goal.forecast")(function* (
  db: SqlClient.SqlClient,
  goal: Goal | null,
  query: NonNullable<ListGoalsInput["forecast"]>,
  runs: TaskRunService["Service"],
  threads: ThreadManagementService["Service"],
  providers: readonly ServerProvider[],
) {
  if (
    !goal ||
    goal.goalTaskId !== query.goalTaskId ||
    (goal.status !== "approved" && !goal.portions[0]?.supervision) ||
    goal.updatedAt !== query.revision
  )
    return;
  const manager = yield* threads.getThreadShell(goal.managerThreadId);
  if (!manager || manager.deletedAt || manager.archivedAt) return;
  const [accessible] = yield* db`SELECT 1 FROM orchestration_v2_projection_threads t
    JOIN projection_projects p ON p.project_id=t.project_id
    WHERE t.thread_id=${goal.managerThreadId} AND t.project_id=${manager.projectId} AND p.deleted_at IS NULL AND p.archived_at IS NULL
    AND t.archived_at IS NULL AND t.deleted_at IS NULL AND json_extract(t.payload_json,'$.guestShare') IS NULL`;
  if (!accessible) return;
  const now = yield* Clock.currentTimeMillis;
  const project = manager.projectId;
  const history = yield* runs.evaluation?.(project) ?? Effect.succeed([]);
  const capacity = runs.capacity
    ? yield* runs.capacity.pipe(Effect.orElseSucceed(() => null))
    : null;
  const mac = macSnapshot();
  const active = goal.portions.filter((p) => p.dispatchState === "running").length;
  const available = mac.interactive && mac.limit > 1 ? mac.limit - 1 : mac.limit;
  const slots = capacity
    ? Math.max(
        0,
        // At 4 the Mac has room, and then nothing limits the number of workers.
        (mac.stale || mac.limit >= 4 ? Infinity : available) - Math.max(0, capacity.used - active),
      )
    : 0;
  const plan=goal.portions[0]?.supervision;
  const result = forecast(plan?{...goal,portions:goal.portions.map(p=>({...p,approved:true}))}:goal, history, plan?Math.min(slots,plan.limits.parallel):slots, now);
  if(plan){
    const estimates=goal.portions.filter(p=>p.dispatchState!=="completed").map(p=>{
      const kind=category(p.title+" "+p.instructions);
      const samples=history.filter(h=>h.category===kind && h.agent===p.agentId && h.outcome==="completed" && h.tokens!=null);
      return samples.length>=3?median(samples.map(h=>h.tokens!)):null;
    });
    result.details.push(estimates.every(n=>n!=null)?"Estimated remaining assignment tokens · "+estimates.reduce<number>((total,n)=>total+(n??0),0).toLocaleString():"Token estimate unavailable. Each assignment needs three comparable metered runs.");
  }
  const timing = yield* executionTiming(db, goal, manager, threads, providers, history, now).pipe(
    Effect.timeout("1300 millis"),
    Effect.catchCause(() => Effect.succeed([] as string[])),
  );
  result.details.push(...timing);
  if (!mac.stale && mac.limit < 4)
    result.details.push(
      "Mac resource pressure · new work limited to " + available + " simultaneous runs.",
    );
  if (capacity?.waiting)
    result.details.push(capacity.waiting + " assignments waiting for shared resources.");
  const next = sweepOrder(goal).find(
    (p) =>
      p.approved &&
      !p.execution?.paused &&
      !p.startedTaskId &&
      p.dispatchState !== "completed" &&
      p.dispatchState !== "needs_attention" &&
      p.dependsOn?.every((i) => goal.portions[i]?.dispatchState === "completed") !== false,
  );
  if (next && slots > 0 && !next.queueReason)
    result.details.push(
      "Next eligible assignment · #" +
        (goal.portions.indexOf(next) + 1) +
        " · " +
        next.agentName +
        ". Existing launch checks still apply.",
    );
  if(plan){
    result.details.push("Approved routing · "+plan.limits.models.map(m=>m.instanceId+" / "+m.model).join(" then "));
    return result;
  }
  const sample =
    next ??
    goal.portions.find((p) => p.dispatchState === "running") ??
    goal.portions.find((p) => p.dispatchState === "needs_attention");
  if (!sample || !manager.modelSelection) return result;
  const brief = sample.title + " " + sample.instructions;
  const base = manager.modelSelection;
  const provider = providers.find((p) => p.instanceId === base.instanceId);
  const delays = yield* db<{
    ms: number;
  }>`SELECT (julianday(min(pt.started_at))-julianday(r.requested_at))*86400000 AS ms
     FROM (SELECT r.thread_id,r.run_id,r.requested_at FROM orchestration_v2_projection_runs r
       JOIN orchestration_v2_projection_threads t ON t.thread_id=r.thread_id
       WHERE t.project_id=${project} AND t.deleted_at IS NULL AND t.archived_at IS NULL
       AND json_extract(t.payload_json,'$.guestShare') IS NULL AND r.status='completed' AND r.provider_instance_id=${base.instanceId}
       ORDER BY r.requested_at DESC LIMIT 20) r
     JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id AND a.thread_id=r.thread_id
     JOIN orchestration_v2_projection_provider_turns pt ON pt.run_attempt_id=a.attempt_id AND pt.thread_id=r.thread_id
     GROUP BY r.run_id HAVING ms>=0`.pipe(Effect.orElseSucceed(() => []));
  const notes = providerNotes(
    history.filter((r) => r.category === category(brief)),
    provider,
    base.model,
    now,
    delays.map((d) => d.ms),
  );
  if (notes.length)
    result.details.push("Manager default · individual agent settings take precedence.", ...notes);
  if (next) {
    const settings = yield* readRouting(db).pipe(Effect.orElseSucceed(() => null));
    if (settings?.policy.models.length) {
      const route = yield* chooseModel(db, settings.policy, {
        project,
        brief,
        base,
        runtime: manager.runtimeMode,
        providers,
        allowed: (instanceId) =>
          threads.isProviderInstanceEnabledForProject({ projectId: project, instanceId }),
      });
      if (route.changed)
        result.details.push(
          "Approved alternative for #" +
            (goal.portions.indexOf(next) + 1) +
            " · " +
            route.selection.instanceId +
            " · " +
            route.selection.model +
            " · " +
            route.reason +
            ". Forecast only.",
        );
    }
  }
  return result;
});
