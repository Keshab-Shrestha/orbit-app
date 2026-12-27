import type { TaskState } from "../api";

/** The lanes of the Board, left to right. A lane is a task state. */
export const LANES: ReadonlyArray<TaskState> = [
  "needs-you",
  "queued",
  "running",
  "held",
  "done",
  "failed",
];

export const LANE_LABEL: Readonly<Record<TaskState, string>> = {
  "needs-you": "Needs you",
  queued: "Queued",
  running: "Running",
  held: "Quiet",
  done: "Done",
  failed: "Failed",
};

/** One line that says what a lane holds. */
export const LANE_HINT: Readonly<Record<TaskState, string>> = {
  "needs-you": "Waiting for your answer",
  queued: "Waiting for an agent",
  running: "An agent works on it",
  held: "Stopped or stuck",
  done: "Finished",
  failed: "Stopped with an error",
};

/** Legal moves. The owner cannot make a task "running" or "failed" by hand: only an agent can. */
const ALLOWED: Readonly<Record<TaskState, ReadonlyArray<TaskState>>> = {
  "needs-you": ["queued", "done"],
  queued: ["held", "done"],
  running: ["held"],
  held: ["queued", "done"],
  done: ["queued"],
  failed: ["queued", "done"],
};

export function legalTargets(from: TaskState): ReadonlyArray<TaskState> {
  return ALLOWED[from];
}

export function canMove(from: TaskState, to: TaskState): boolean {
  return ALLOWED[from].includes(to);
}

export type TaskActionId = "approve" | "retry" | "stop" | "resume";

export interface TaskAction {
  readonly id: TaskActionId;
  readonly label: string;
  readonly to: TaskState;
}

/** The one-click actions of a card, per state. Each target is a legal move. */
export function actionsFor(state: TaskState): ReadonlyArray<TaskAction> {
  switch (state) {
    case "needs-you":
      return [{ id: "approve", label: "Approve", to: "queued" }];
    case "failed":
      return [{ id: "retry", label: "Retry", to: "queued" }];
    case "queued":
    case "running":
      return [{ id: "stop", label: "Stop", to: "held" }];
    case "held":
      return [{ id: "resume", label: "Resume", to: "queued" }];
    case "done":
      return [];
  }
}
