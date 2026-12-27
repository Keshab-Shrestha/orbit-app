import type { TaskRunLane } from "../api";
import { runView, type RunView } from "./taskRun";

// ADR-079. A Board task follows the thread of its latest run. These are the pure rules.

/** The newest run of each task. `runs` is newest first, as the sidecar lists them. */
export function latestRunByTask<T extends { readonly taskId: string }>(runs: ReadonlyArray<T>): Map<string, T> {
  const latest = new Map<string, T>();
  for (const run of runs) if (!latest.has(run.taskId)) latest.set(run.taskId, run);
  return latest;
}

/**
 * The lane a task moves to for the state of its thread, or null when the thread is not loaded.
 * A finished run goes to "needs-you": the owner reviews what the agent made, then moves the task to Done.
 */
export function laneFor(view: RunView): TaskRunLane | null {
  if (view.label === "Thread not loaded") return null;
  if (view.active) return view.label === "Starting" || view.label === "Running" ? "running" : "needs-you";
  switch (view.label) {
    case "Failed":
      return "failed";
    case "Stopped":
      return "held";
    default:
      return "needs-you";
  }
}

/** The lane for a thread status, in one call. */
export function laneForStatus(status: string | undefined, needsYou: boolean): TaskRunLane | null {
  return laneFor(runView(status, needsYou));
}
