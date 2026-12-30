import { MessageId, type Goal, type GoalPortion } from "@orbit/contracts";
import { PROJECT_BOT_RETRY } from "@orbit/shared/goalProgress";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { botAgentId, botOf, isBotGoal } from "../bots/ProjectBots.ts";
import * as TaskRuns from "../taskRuns/TaskRunService.ts";
import { diagnoseFailure, readRunEnd } from "../taskRuns/TeamPortionRecovery.ts";
import * as Goals from "./GoalService.ts";

/** The wait before each try. The bot stops after the last one. */
const WAITS = [30_000, 120_000, 600_000];
/** A resumed run must show up in this time. */
const START_LIMIT = 600_000;
const ASKED = -1;

/** Failures of parts that never started work. A repeat cannot repeat an action. */
const START_FAILED =
  /^(?:No eligible (?:tool-free|implementation) model|The isolated (?:review was interrupted|specialist could not return)|Review inputs, provider access or specialist identity changed)/;

const setup = Effect.fn("ProjectBot.setup")(function* (sql: SqlClient.SqlClient) {
  yield* sql`CREATE TABLE IF NOT EXISTS orbit_project_bot_tries (
    assignment TEXT PRIMARY KEY, tries INTEGER NOT NULL, source TEXT NOT NULL, next_at INTEGER NOT NULL)`;
});

/** Only a part that did no work is safe to try again. `ask` is the reason to give to the owner. */
const plan = Effect.fn("ProjectBot.plan")(function* (part: GoalPortion, reason: string) {
  if (!part.startedTaskId) return START_FAILED.test(reason) ? { kind: "restart" as const } : { kind: "ask" as const, reason };
  const { runs: [run] } = yield* (yield* TaskRuns.TaskRunService).list({ taskId: part.startedTaskId, history: { limit: 1 } });
  const history = run?.history;
  if (!run || !history?.available || !history.runtimeId || !history.checkout || run.agentId !== part.agentId ||
      history.runtimeId !== part.lastRunId) return { kind: "ask" as const, reason };
  const end = yield* readRunEnd(run, history.runtimeId);
  // Work may already have an effect outside this chat. Only the owner can confirm it.
  if (!end || end.stopped || end.possible_action || end.uncertain_write) return { kind: "ask" as const, reason };
  if (history.status === "failed") {
    const cause = diagnoseFailure(end.failure ?? "");
    if (cause !== "transient" && !cause.startsWith("The assignment failed.")) return { kind: "ask" as const, reason: cause };
  } else if (!(end.restarted || (history.status === "interrupted" && end.interrupted))) return { kind: "ask" as const, reason };
  return { kind: "resume" as const, run, source: history.runtimeId, checkout: history.checkout, branch: history.branch };
});

/**
 * Decides what happens to a stopped part. "working" keeps the manager asleep.
 * Any other text is the reason that the manager and the owner get. null means that the bot does not act.
 */
export const projectBot = Effect.fn("ProjectBot.check")(function* (goal: Goal, part: GoalPortion) {
  if (!part.assignmentId || goal.portions[0]?.supervision || part.execution?.paused) return null;
  const reason = (part.dispatchError ?? "").replace(PROJECT_BOT_RETRY, "").trimStart();
  if (/assignment was stopped|owner stopped/i.test(reason)) return null;
  // A specialist that gave an answer did not fail. Its question goes to the owner.
  const answer = part.execution?.assessment?.state;
  if (answer && answer !== "blocked" && answer !== "pending") return null;
  const sql = yield* SqlClient.SqlClient;
  yield* setup(sql);
  const on = isBotGoal(goal) && (yield* botOf(sql, goal.managerAgentId.slice(botAgentId("").length)))?.retry;
  if (!on) return part.dispatchError?.startsWith(PROJECT_BOT_RETRY) ? reason : null;

  const goals = yield* Goals.GoalService;
  const now = yield* Clock.currentTimeMillis;
  const id = part.assignmentId;
  const key = part.lastRunId ?? "start";
  const [row = { tries: 0, source: "", next_at: 0 }] = yield* sql<{ tries: number; source: string; next_at: number }>`
    SELECT tries, source, next_at FROM orbit_project_bot_tries WHERE assignment = ${id}`;
  const save = (tries: number, source: string, next: number) => sql`
    INSERT INTO orbit_project_bot_tries VALUES (${id}, ${tries}, ${source}, ${next})
    ON CONFLICT(assignment) DO UPDATE SET tries = excluded.tries, source = excluded.source, next_at = excluded.next_at`;
  const ask = (text: string) => save(row.tries, key, ASKED).pipe(
    Effect.as(row.tries ? `Project bot tried ${row.tries} time${row.tries === 1 ? "" : "s"}. ${text}` : text));

  if (row.next_at === ASKED && row.source === key) return part.dispatchError ?? "";
  // The bot resumed this run. The new run is not visible yet.
  if (row.source === `resumed:${key}`) return now < row.next_at ? "working" : yield* ask(reason);
  const next = yield* plan(part, reason);
  if (next.kind === "ask") return yield* ask(next.reason);
  const wait = WAITS[row.tries];
  if (wait === undefined) return yield* ask(reason);
  if (row.source !== `wait:${key}`) {
    yield* save(row.tries, `wait:${key}`, now + wait);
    yield* goals.updateAssignment(goal.goalTaskId, { ...part, dispatchError: `${PROJECT_BOT_RETRY} ${reason}` });
    return "working";
  }
  if (now < row.next_at) return "working";

  if (next.kind === "restart") {
    yield* save(row.tries + 1, "", 0);
    yield* goals.updateAssignment(goal.goalTaskId, {
      ...part, dispatchState: "queued", queueReason: undefined, dispatchError: undefined, notified: false,
      ...(part.execution ? { execution: { ...part.execution, provider: undefined, model: undefined, evidence: undefined, decision: undefined } } : {}),
    });
    return "working";
  }
  // The request ID comes from the stopped run, so a crash here cannot start a second run.
  const taskRuns = yield* TaskRuns.TaskRunService;
  const sent = yield* goals.whileAssigned(goal.goalTaskId, id, taskRuns.requestChanges({
    runId: next.run.id, requestId: MessageId.make(`task-run-recovery:${next.source}`), recoverFromRunId: next.source,
    checkout: next.checkout, branch: next.branch, taskTitle: part.title, feedback: "Continue the interrupted assignment.",
  }, { automaticRecovery: true, instructions: part.instructions }).pipe(Effect.result));
  if (sent === null) return "working";
  if (sent._tag === "Failure") {
    if (!["concurrency_limit", "workspace_busy", "active_run"].includes(sent.failure.reason)) return yield* ask(`${reason} ${sent.failure.message}`);
    yield* save(row.tries, row.source, now + WAITS[0]!);
    return "working";
  }
  yield* save(row.tries + 1, `resumed:${key}`, now + START_LIMIT);
  return "working";
});
