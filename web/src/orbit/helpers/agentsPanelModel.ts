import type { Goal } from "@orbit/contracts";
import type { PortionState } from "@orbit/shared/projectDelivery";

import type { Task } from "../api";
import type { Tone } from "./format";
import { portionState, RESERVED_PORTION } from "./goalModel";

// ADR-143. The "Agents" section of the thread details: the agents that work on a goal, and their chats. Pure rules, no hooks.

export interface RunLink {
  readonly taskId: string;
  readonly threadId: string;
}

export interface AgentRow {
  readonly title: string;
  readonly agentName: string;
  readonly state: Tone;
  /** The chat of the run, or null while the portion has not started a run. */
  readonly threadId: string | null;
}

const CHAT_TONE: Readonly<Record<PortionState, Tone | null>> = {
  not_started: null,
  working: { tone: "live", label: "Working" },
  done: { tone: "success", label: "Done" },
  failed: { tone: "danger", label: "Failed" },
  stopped: { tone: "idle", label: "Stopped" },
};
const toneOfChat = (state: PortionState | undefined): Tone | null => (state === undefined ? null : CHAT_TONE[state]);

const TASK_STATE_OF_CHAT: Readonly<Partial<Record<PortionState, Task["state"]>>> = { working: "running", done: "done", failed: "failed" };

/**
 * The Board tasks, with the state of a run task taken from its run chat when the window holds it. The Board task of an agent run stays "queued", so the
 * goal card would say "Queued" for a part that is done. A stopped chat keeps the Board state, because the Board has no honest word for it.
 */
export function tasksWithRunStates(tasks: ReadonlyArray<Task>, runs: ReadonlyArray<RunLink>, chatStates: ReadonlyMap<string, PortionState>): ReadonlyArray<Task> {
  return tasks.map((task) => {
    const link = runs.find((candidate) => candidate.taskId === task.id);
    const state = link === undefined ? undefined : TASK_STATE_OF_CHAT[chatStates.get(link.threadId) ?? "not_started"];
    return state === undefined ? task : { ...task, state };
  });
}

export interface AgentsView {
  readonly goalTitle: string;
  /** Null when the open chat is the manager. Else the chat of the manager. */
  readonly managerThreadId: string | null;
  readonly rows: ReadonlyArray<AgentRow>;
}

/** The goal of an open chat: the goal whose manager it is, or the goal that started its run. */
export function goalForThread(goals: ReadonlyArray<Goal>, runs: ReadonlyArray<RunLink>, threadId: string): Goal | null {
  // A chat with a project bot can have many goals. The plan that waits comes first, then the newest.
  const own = goals.filter((goal) => goal.managerThreadId === threadId);
  const managed = own.findLast((goal) => goal.status === "proposed") ?? own.at(-1);
  if (managed) return managed;
  const taskId = runs.find((run) => run.threadId === threadId)?.taskId;
  if (taskId === undefined) return null;
  return goals.find((goal) => goal.portions.some((portion) => portion.startedTaskId === taskId)) ?? null;
}

/** The part of a chat item that `starterGoal` reads. */
export interface StarterItem {
  readonly type: string;
  readonly senderThreadId?: string | undefined;
}

/**
 * ADR-180 (P1a). The goal that this chat started: a goal whose manager chat opened with a message sent by this chat.
 * `managerItems` holds the items of each manager chat, by the id of the manager chat.
 */
export function starterGoal(
  goals: ReadonlyArray<Goal>,
  managerItems: ReadonlyMap<string, ReadonlyArray<StarterItem>>,
  threadId: string,
): Goal | null {
  const sentBy = (goal: Goal) =>
    managerItems.get(goal.managerThreadId)?.some((item) => item.type === "user_message" && item.senderThreadId === threadId) ?? false;
  return goals.find(sentBy) ?? null;
}

/** One row per portion of the split. A chat with no goal, or a goal with no split yet, has no view. */
export function agentsView(input: {
  readonly goals: ReadonlyArray<Goal>;
  readonly runs: ReadonlyArray<RunLink>;
  readonly tasks: ReadonlyArray<Task>;
  readonly threadId: string;
  readonly goalTitleOf: (goalTaskId: string) => string;
  /** The goal that this chat started, when it is not a chat of the goal itself. */
  readonly starter?: Goal | null;
  /**
   * The state of a run chat, by chat id, when the window holds it. It wins over the Board task: the Board task of an agent run stays "queued" after
   * the run ends, and the chat is the truth.
   */
  readonly chatStates?: ReadonlyMap<string, PortionState>;
}): AgentsView | null {
  const goal = goalForThread(input.goals, input.runs, input.threadId) ?? input.starter ?? null;
  if (goal === null || goal.portions.length === 0) return null;
  const rows = goal.portions.map((portion): AgentRow => {
    const started = portion.startedTaskId !== null && portion.startedTaskId !== RESERVED_PORTION;
    const run = started ? input.runs.find((link) => link.taskId === portion.startedTaskId) : undefined;
    return {
      title: portion.title,
      agentName: portion.agentName,
      state: portion.dispatchState ? portionState(portion, input.tasks) :
        toneOfChat(run === undefined ? undefined : input.chatStates?.get(run.threadId)) ?? portionState(portion, input.tasks),
      threadId: run?.threadId ?? null,
    };
  });
  return {
    goalTitle: input.goalTitleOf(goal.goalTaskId),
    managerThreadId: goal.managerThreadId === input.threadId ? null : goal.managerThreadId,
    rows,
  };
}
