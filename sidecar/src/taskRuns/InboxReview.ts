import { readOnlyInspection } from "../orchestration-v2/ExecutionControls.ts";
import type { OrchestrationV2TurnItem, TaskRun } from "@orbit/contracts";
import { isCheckCommand, requiredChecks } from "@orbit/shared/runEvidence";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { sendComputerCommand } from "../computer/ComputerClient.ts";
import { GoalService } from "../goals/GoalService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { verificationFor } from "../workspace/verification.ts";
import { TaskRunService } from "./TaskRunService.ts";
import { recoverTeamPortion } from "./TeamPortionRecovery.ts";

type Outcome = NonNullable<TaskRun["inbox"]>;
type Candidate = { id: string; task_id: string; runtime: string; status: string; first_wait: number | null };
const review = "Review the result. Orbit could not verify it against the current files.";

export function requiresOwner(description: string) {
  return /\b(approve|approval|review by|manual review|ask me|permission|publish|deploy|send|push|merge|purchase|payment|delete|remove\s+(?:the\s+)?(?:files?|folders?|directories|accounts?|users?|records?|databases?|credentials?)|overwrite|destroy|transfer|release|credentials?|secrets?|passwords?|production)\b/i.test(
    description.replace(/\b(?:do not|don't|never)\s+(?:deploy|publish|push|merge|send)\b/gi, ""),
  );
}

export function verifiedLocally(
  items: readonly OrchestrationV2TurnItem[],
  check: Pick<Awaited<ReturnType<typeof verificationFor>>, "label" | "blocked" | "verifiedCommand">,
) {
  if (check.label !== "Verified" || check.blocked || !check.verifiedCommand) return false;
  let bound = false;
  for (const item of items) {
    if (item.type === "command_execution") {
      if (!item.parentItemId && !item.monitor && readOnlyInspection(item)) continue;
      if (!isCheckCommand(item.input) || item.monitor || item.parentItemId) return false;
      if (
        item.input.trim() === check.verifiedCommand.trim() &&
        (item.exitCode === 0 || item.exitCode === undefined) &&
        item.status === "completed" &&
        !!item.verification?.input &&
        item.verification.input === item.verification.result
      )
        bound = true;
    } else if (item.type === "file_change") {
      if (
        item.status !== "completed" ||
        item.changes?.some((c) => /delete|remove/i.test(c.operation)) ||
        item.diffStr?.includes("+++ /dev/null")
      )
        return false;
    } else if (
      ![
        "assistant_message",
        "user_message",
        "reasoning",
        "file_search",
        "file_read",
        "checkpoint",
      ].includes(item.type)
    ) {
      return false;
    }
  }
  return bound;
}

export const inboxSweep = Effect.fn("InboxReview.sweep")(function* (
  send: typeof sendComputerCommand = sendComputerCommand,
  verify: typeof verificationFor = verificationFor,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* Clock.currentTimeMillis;
  yield* sql`CREATE TABLE IF NOT EXISTS mac_inbox_outcomes(
    task_run TEXT PRIMARY KEY, runtime TEXT NOT NULL, kind TEXT NOT NULL,
    reason TEXT NOT NULL, next_check INTEGER NOT NULL DEFAULT 0)`;
  yield* sql`CREATE TABLE IF NOT EXISTS mac_inbox_waits(
    task_run TEXT PRIMARY KEY, runtime TEXT NOT NULL, first_wait INTEGER NOT NULL)`;
  // Never replay old failures on the first launch after an upgrade.
  yield* sql`INSERT OR IGNORE INTO mac_inbox_outcomes VALUES('',${DateTime.formatIso(DateTime.makeUnsafe(now))},'start','',0)`;
  const candidates = yield* sql<Candidate>`
    SELECT t.id,t.task_id,r.run_id AS runtime,r.status,w.first_wait FROM task_runs t
    JOIN orchestration_v2_projection_runs r ON r.run_id = (
      SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id=t.thread_id
      ORDER BY ordinal DESC LIMIT 1)
    LEFT JOIN mac_inbox_outcomes o ON o.task_run=t.id AND o.runtime=r.run_id
    LEFT JOIN mac_inbox_waits w ON w.task_run=t.id AND w.runtime=r.run_id
    WHERE t.id NOT LIKE 'workflow-step:%' AND t.id NOT LIKE 'goal-assignment:%'
      AND r.completed_at >= (SELECT runtime FROM mac_inbox_outcomes WHERE task_run='')
      AND r.status IN ('completed','failed') AND r.requested_at >= t.started_at
      AND (o.task_run IS NULL OR (o.kind IN ('recovering','waiting') AND o.next_check<=${now}))
      AND NOT EXISTS (SELECT 1 FROM task_runs n WHERE (n.task_id=t.task_id OR n.thread_id=t.thread_id)
        AND (n.started_at,n.rowid)>(t.started_at,t.rowid))
    ORDER BY COALESCE(o.next_check,CAST(strftime('%s',r.completed_at) AS INTEGER)*1000),r.completed_at LIMIT 8`;
  if (!candidates.length) return;
  const tasks = yield* TaskRunService;
  const threads = yield* ThreadManagementService;
  const goals = yield* GoalService;
  const managed = new Set(
    (yield* goals.list()).flatMap((g) => [
      g.goalTaskId,
      ...g.portions.flatMap((p) => [
        p.startedTaskId,
        ...(p.previousAssignments ?? []).map((old) => old.startedTaskId),
      ]),
    ]),
  );
  for (const row of candidates) {
    const save = (kind: Outcome["kind"] | "skip" | "waiting", reason = "", next = 0) =>
      sql.withTransaction(Effect.gen(function* () {
        if (kind === "waiting" || kind === "recovering") {
          yield* sql`INSERT OR REPLACE INTO mac_inbox_waits VALUES(${row.id},${row.runtime},${row.first_wait ?? now})`;
        } else if (row.first_wait != null) {
          yield* sql`DELETE FROM mac_inbox_waits WHERE task_run=${row.id}`;
        }
        yield* sql`INSERT OR REPLACE INTO mac_inbox_outcomes VALUES(${row.id},${row.runtime},${kind},${reason},${next})`;
      }));
    const wait = () => row.first_wait != null && now - row.first_wait >= 120_000
      ? save(row.status === "failed" ? "failed" : "review", "Orbit could not confirm the result. Inspect the latest run.")
      : save("waiting", "", now + 10_000);
    const inspect = Effect.gen(function* () {
      if (managed.has(row.task_id)) return yield* save("skip");
      const {
        runs: [run],
      } = yield* tasks.list({ taskId: row.task_id, history: { limit: 1 } });
      const h = run?.history;
      if (
        !run ||
        run.id !== row.id ||
        !h?.available ||
        h.runtimeId !== row.runtime ||
        h.status !== row.status
      )
        return yield* save("skip");
      const current = Effect.gen(function* () {
        const shell = yield* threads.getThreadShell(run.threadId);
        const { subagents } = yield* threads.getThreadRecords(run.threadId, ["subagents"]);
        return (
          !subagents.some((s) => s.result === null) &&
          !!shell &&
          !shell.archivedAt &&
          !shell.deletedAt &&
          shell.projectId === run.projectId &&
          shell.latestRunId === row.runtime &&
          !shell.activeRunId &&
          !shell.latestRunStopRequested &&
          !shell.pendingRuntimeRequest &&
          !shell.hasActionableProposedPlan &&
          !shell.pendingGuestMessageCount &&
          !shell.pendingBackgroundTasks?.length &&
          !shell.blockedOnThreadWait &&
          (yield* tasks.latestForThread(run.threadId))?.id === run.id
        );
      });
      const fallback = () =>
        row.status === "failed"
          ? save("failed", "Check the failed run before resuming.")
          : save("review", review);
      if (!(yield* current)) return yield* wait();
      const result = yield* Effect.promise(() =>
        send({
          cmd: "workflow",
          op: "inbox_task",
          task_id: run.taskId,
        }),
      );
      if (result.kind !== "reply" || !result.reply.ok) return yield* wait();
      const task = result.reply;
      if (task.state === "queued" && !task.managed) return yield* wait();
      if (task.managed || !["running", "needs-you", "failed"].includes(String(task.state)))
        return yield* save("skip");
      if (task.agentId !== run.agentId || typeof task.at !== "number") return yield* fallback();
      const description = [task.title, task.detail].join("\n");
      if (requiresOwner(description))
        return yield* save(
          row.status === "failed" ? "failed" : "review",
          "Review the requested action and confirm its result. Check the chat for any outstanding request.",
        );
      if (row.status === "failed") {
        if (!run.agentId || task.state === "needs-you" || !(yield* current))
          return yield* fallback();
        const stillEligible = Effect.gen(function* () {
          const fresh = yield* Effect.promise(() =>
            send({ cmd: "workflow", op: "inbox_task", task_id: run.taskId }),
          );
          return (
            fresh.kind === "reply" &&
            fresh.reply.ok === true &&
            fresh.reply.at === task.at &&
            fresh.reply.agentId === run.agentId &&
            fresh.reply.state === task.state &&
            (yield* current)
          );
        }).pipe(Effect.orElseSucceed(() => false));
        const retry = yield* recoverTeamPortion({
          run,
          agentId: run.agentId,
          title: String(task.title),
          stillEligible,
        });
        if (retry.status === "waiting_slot") {
          if (row.first_wait != null && now - row.first_wait >= 900_000)
            return yield* save("failed", "Still waiting for capacity after 15 minutes. Check the workspace or retry manually.");
          return yield* save("recovering", retry.reason, now + 15_000);
        }
        if (retry.status === "waiting_provider" || retry.status === "resuming")
          return yield* save(
            "recovering",
            retry.status === "waiting_provider"
              ? "Waiting for the original provider"
              : "Resuming with the same agent",
            (retry.status === "waiting_provider" ? retry.nextCheck : undefined) ?? now + 15000,
          );
        if (retry.status === "stopped") return yield* save("skip");
        return yield* save(
          "failed",
          retry.status === "needs_attention"
            ? retry.reason.split(" Last completed step:")[0]!.slice(0, 240)
            : "Review the failed run before retrying.",
        );
      }
      if (!h.checkout || task.state === "failed") return yield* fallback();
      const records = yield* threads.getThreadRecords(run.threadId, ["messages", "turnItems"], {
        messageRoles: ["assistant"],
        messageRunIds: h.runtimeIds,
        turnItemRunIds: h.runtimeIds,
      });
      if (!records.messages.some((m) => m.runId === h.runtimeId && !m.streaming && m.text.trim()))
        return yield* fallback();
      const items = records.turnItems.filter((i) => i.runId && h.runtimeIds.includes(i.runId));
      const checks = [
        ...new Set([...(run.skillContext?.requiredChecks ?? []), ...requiredChecks(description)]),
      ];
      const proof = yield* Effect.promise(() => verify(h.checkout, items, checks));
      if (items.some(item => item.type === "command_execution" && isCheckCommand(item.input) &&
        item.verification && (!item.verification.input || !item.verification.result)) && proof.label !== "Check failed")
        return yield* save("review", "Orbit could not record the checked revision. Large workspaces or links can prevent this. Review the changes and check results.");
      if (proof.blocked)
        return yield* save(
          "review",
          proof.label === "Stale"
            ? "Files changed after verification. Run the checks again before marking this done."
            : proof.label === "Check failed"
              ? "A check failed. Inspect the results and request a correction."
              : "Required checks are missing or incomplete. Inspect the run before marking it done.",
        );
      if (!verifiedLocally(items, proof)) return yield* fallback();
      if (!(yield* current)) return yield* wait();
      const finished = yield* Effect.promise(() =>
        send({
          cmd: "workflow",
          op: "finish_verified",
          task_id: run.taskId,
          at_ms: Number(task.at),
        }),
      );
      if (finished.kind !== "reply" || finished.reply.state !== "done") return yield* fallback();
      return yield* save("verified", "Checks passed on the current revision.");
    });
    yield* inspect.pipe(Effect.catch(() => wait()));
  }
});
