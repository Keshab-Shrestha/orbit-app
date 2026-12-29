import {
  isRuntimeModeAbove,
  RuntimeMode,
  type ProviderInteractionMode,
  type OrchestrationV2TurnItem,
} from "@orbit/contracts";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

export function exceedsGrant(
  runtime: RuntimeMode,
  interaction: ProviderInteractionMode,
  grant: { runtime_mode: string; interaction_mode: string } | undefined,
) {
  return (
    !grant ||
    !Schema.is(RuntimeMode)(grant.runtime_mode) ||
    isRuntimeModeAbove(runtime, grant.runtime_mode) ||
    (grant.interaction_mode !== "default" && interaction !== "plan")
  );
}

const preparation = (i: OrchestrationV2TurnItem) =>
  i.type === "command_execution" &&
  i.id?.includes("native-item:workspace-preparation%3A") &&
  i.input === "Preparing workspace" &&
  i.title === "Workspace ready" &&
  i.status === "completed";

export function readOnlyInspection(i: OrchestrationV2TurnItem) {
  return preparation(i) || (i.type === "command_execution" && i.status === "completed" &&
    /^(?:pwd|whoami|git (?:status|diff --stat|rev-parse HEAD)|ls(?: -[al]+)?)$/.test(i.input.trim()));
}

export function needsReceipt(items: readonly OrchestrationV2TurnItem[]) {
  return items.some((i) => {
    if (readOnlyInspection(i)) return false;
    return [
      "file_change",
      "command_execution",
      "dynamic_tool",
      "subagent",
      "approval_request",
      "user_input_request",
      "secret_request",
      "link_request",
      "thread_created",
      "handoff",
      "fork",
      "run_interrupt_request",
    ].includes(i.type);
  });
}

export const receiptWarning =
  "A previous action may have taken effect. Verify its result in the original chat before continuing.";

export const dispatchHold = Effect.fn("execution.dispatchHold")(function* (
  db: SqlClient.SqlClient,
  input: {
    thread: string;
    project: string;
    run: string;
    runtime: RuntimeMode;
    interaction: ProviderInteractionMode;
    scheduled?: string | undefined;
    source?: string | undefined;
  },
) {
  if (input.scheduled) {
    const [task] = yield* db<{
      runtime_mode: string;
      interaction_mode: string;
      thread_id: string | null;
      project_id: string;
    }>`SELECT runtime_mode,interaction_mode,thread_id,project_id FROM scheduled_tasks WHERE task_id=${input.scheduled}`;
    if (
      !task ||
      (task.thread_id ? task.thread_id !== input.thread : task.project_id !== input.project) ||
      exceedsGrant(input.runtime, input.interaction, task)
    )
      return "The scheduled task or its permissions changed. Review the schedule before running it again.";
  }
  if (input.source) {
    const [prior] = yield* db<{
      runtime_mode: string;
      interaction_mode: string;
      scheduled: string | null;
    }>`
      SELECT g.runtime_mode,g.interaction_mode,g.scheduled FROM mac_run_grants g
      WHERE g.run=${input.source} AND g.thread=${input.thread} AND g.project=${input.project}`;
    if (!prior || exceedsGrant(input.runtime, input.interaction, prior))
      return "Original run permissions could not be confirmed. Review the chat before resuming.";
    if (prior.scheduled && prior.scheduled !== input.scheduled)
      return "Review the interrupted schedule before starting another occurrence.";
  }
  yield* db`INSERT OR IGNORE INTO mac_run_grants(run,thread,project,runtime_mode,interaction_mode,scheduled)
    VALUES(${input.run},${input.thread},${input.project},${input.runtime},${input.interaction},${input.scheduled ?? null})`;
  const [stored] = yield* db<{ runtime_mode: string; interaction_mode: string }>`
    SELECT runtime_mode,interaction_mode FROM mac_run_grants WHERE run=${input.run} AND thread=${input.thread} AND project=${input.project}`;
  return exceedsGrant(input.runtime, input.interaction, stored)
    ? "Permissions changed since this run began. Review before retrying."
    : null;
});

export const initializeGrants = Effect.fn("execution.grants")(function* (db: SqlClient.SqlClient) {
  yield* db`CREATE TABLE IF NOT EXISTS mac_run_grants(
    run TEXT PRIMARY KEY,thread TEXT NOT NULL,project TEXT NOT NULL,runtime_mode TEXT NOT NULL,interaction_mode TEXT NOT NULL,scheduled TEXT)`;
  yield* db`DELETE FROM mac_run_grants WHERE NOT EXISTS (
    SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.run_id=mac_run_grants.run AND r.thread_id=mac_run_grants.thread)`;
});
