import { botRetrying, supervisionHold } from "@orbit/shared/goalProgress";
import type { Goal, GoalPortion, GoalStatus } from "@orbit/contracts";

import type { Task } from "../api";
import { taskTone, type Tone } from "./format";

// ADR-134 (G3). The pure rules of the goal card: words, the state of a portion, the "New goal" prompt.

export const GOAL_STATUS_LABEL: Readonly<Record<GoalStatus, string>> = {
  planning: "Planning",
  proposed: "Waiting for your OK",
  approved: "Approved",
  stopped: "Stopped",
};

/** A goal that waits for the split: the owner decides with Approve or Reject on the goal card. A plain task move must not skip this decision. */
export const holdsForSplit = (goal: Pick<Goal, "status"> | null | undefined): boolean =>
  goal?.status === "planning" || goal?.status === "proposed";

/** The word for a part that did not finish. The scheduler gives the reason as text. */
export const stopLabel = (reason?: string | null): "Failed" | "Stopped" =>
  /\bfailed\b/i.test(reason ?? "") ? "Failed" : "Stopped";

/** The parts that did not finish, for example "7 failed · 1 stopped". */
function stopSummary(parts: ReadonlyArray<GoalPortion>): string {
  const failed = parts.filter((part) => stopLabel(part.dispatchError) === "Failed").length;
  const stopped = parts.length - failed;
  return [failed && `${failed} failed`, stopped && `${stopped} stopped`].filter(Boolean).join(" · ");
}

// Older goals lack dispatch states. Preserve their existing task-based status.
export function pendingGoalStatus(goal?: Goal | null) {
  if (goal?.status !== "approved") return null;
  const plan=goal.portions[0]?.supervision;
  if(plan && !goal.portions.every(p=>p.dispatchState==="completed"&&p.notified)){
    if(plan.paused)return {label:"Scheduling paused",tone:"warn" as const};
    if(plan.stage==="pilot" && goal.portions[0]?.dispatchState==="completed" && goal.portions[0]?.notified)
      return {label:"Review pilot",tone:"warn" as const};
    if(supervisionHold(goal,Date.now()))return {label:"Review limits",tone:"warn" as const};
  }
  const unfinished = goal.portions.filter(part => part.dispatchState === "needs_attention" && !botRetrying(part));
  if (unfinished.length) return { label: stopSummary(unfinished), tone: "warn" as const };
  return goal.portions.some(part => part.dispatchState !== undefined && part.dispatchState !== "completed")
    ? { label: "Team in progress", tone: "live" as const }
    : null;
}

export const SPLIT_FIRST_TEXT = "Approve or reject the split first. Use the buttons on the goal card.";

/** The `startedTaskId` of a portion while its run is starting. */
export const RESERVED_PORTION = "reserved";

/** Goals that wait for the owner to decide on the split. */
export function goalDecision(goal:Goal){
  if(goal.status==="proposed")return goal.portions[0]?.supervision?"Review the project plan and authorize a read-only pilot.":"Review the proposed plan.";
  const plan=goal.portions[0]?.supervision;
  if(!plan||plan.paused||goal.status!=="approved"||goal.portions.every(p=>p.dispatchState==="completed"&&p.notified))return "";
  if(goal.portions.some(p=>p.dispatchState==="needs_attention"))return "";
  const held=supervisionHold(goal,Date.now());
  if(held)return held;
  return goal.portions.find(p=>p.dispatchError?.startsWith("Waiting for an approved model")||p.dispatchError?.startsWith("The approved"))?.dispatchError??"";
}
export const proposedCount = (goals: ReadonlyArray<Goal>): number => goals.filter(goalDecision).length;

/** The goal row of each goal task, by task id. */
export const goalsByTask = (goals: ReadonlyArray<Goal>): ReadonlyMap<string, Goal> =>
  new Map(goals.map((goal) => [goal.goalTaskId, goal]));

/** The state of one portion: not started, starting, or the state of the task of its run. */
export function portionState(portion: GoalPortion, tasks: ReadonlyArray<Task>): Tone {
  switch (portion.dispatchState) {
    case "waiting": return { tone: "idle", label: "Waiting for a result" };
    case "queued": return { tone: "idle", label: "Queued" };
    case "running": return { tone: "live", label: "Running" };
    case "completed": return { tone: "success", label: "Result returned" };
    case "needs_attention": return botRetrying(portion) ? { tone: "live", label: "Retrying" } : { tone: "warn", label: stopLabel(portion.dispatchError) };
  }
  if (portion.startedTaskId === null) return { tone: "idle", label: "Not started" };
  if (portion.startedTaskId === RESERVED_PORTION) return { tone: "live", label: "Starting" };
  const task = tasks.find((row) => row.id === portion.startedTaskId);
  return task ? taskTone(task.state) : { tone: "idle", label: "Task not found" };
}

/** The text that "New goal" puts in a new chat with the project bot. The owner reads it and sends it. */
export const goalPrompt = (text: string): string =>
  `Goal: ${text.trim()}`;

/** The words for a failed goal call. A `GoalError` carries its own message. */
export const goalErrorText = (cause: unknown): string =>
  cause instanceof Error && cause.message.trim() !== "" ? cause.message : "The goal call failed.";

/** The warning for a stop that left chats running, or null for a clean stop. `threadIds` are the chats to open. */
export function stopWarning(failedThreads: ReadonlyArray<string>): { readonly text: string; readonly threadIds: ReadonlyArray<string> } | null {
  if (failedThreads.length === 0) return null;
  return {
    text: `Stopped, but ${failedThreads.length} ${failedThreads.length === 1 ? "chat" : "chats"} did not stop. Open each chat and press Stop.`,
    threadIds: failedThreads,
  };
}

/** A plan of a project bot that the owner approves in the chat. A supervised project has its review on the Board. */
export const isBotPlan = (goal: Goal): boolean => goal.status === "proposed" && isUnstartedBotPlan(goal);
/** The same plan, also after the owner dropped it. */
export const isUnstartedBotPlan = (goal: Goal): boolean =>
  goal.managerAgentId.startsWith("bot:") && goal.status !== "approved" && !goal.portions.some((part) => part.approved || part.supervision);
