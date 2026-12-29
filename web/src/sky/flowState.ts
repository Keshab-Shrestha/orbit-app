import type { Task, WorkflowRunRecord, WorkflowStep } from "../orbit/api";
import type { NodeRunState } from "../orbit/automations/nodes";

const STATE: Record<Task["state"], NodeRunState> = {
  queued: "waiting", held: "waiting", "needs-you": "waiting", running: "running", done: "ok", failed: "failed",
};

/** The state of each step in a run that is active now. A step without a task waits. */
export function executionStates(
  run: WorkflowRunRecord,
  steps: ReadonlyArray<WorkflowStep>,
  tasks: ReadonlyArray<Task>,
): Record<string, NodeRunState> {
  const ids = run.executedSteps ?? steps;
  return Object.fromEntries((run.stepProgress ?? []).flatMap(({ taskId }, index) => {
    const id = ids[index]?.id;
    if (!id) return [];
    if (run.cancelledSteps?.includes(index + 1)) return [[id, "skipped" as const]];
    if (!taskId) return [[id, "waiting" as const]];
    return [[id, STATE[tasks.find((task) => task.id === taskId)?.state ?? "running"]]];
  }));
}
