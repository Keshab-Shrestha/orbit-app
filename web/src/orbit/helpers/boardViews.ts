import type { Goal } from "@orbit/contracts";

import type { Agent, Task, TaskState } from "../api";
import { parseTab, type TabDef } from "../pageTabs";
import { goalsByTask } from "./goalModel";
import { subtasksOf } from "./subtasks";
import { LANES } from "./transitions";

/** The three views of the Board. The first one is the default. */
export const BOARD_VIEWS = [
  { id: "goals", label: "Goals" },
  { id: "states", label: "Board" },
  { id: "agents", label: "Agents" },
] as const satisfies ReadonlyArray<TabDef<string>>;
export type BoardView = (typeof BOARD_VIEWS)[number]["id"];

/** Reads the `view` search value. An unknown value means Goals. */
export const parseBoardView = (value: unknown): BoardView => parseTab(BOARD_VIEWS, value);

const newest = (a: Task, b: Task) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
const MAX_DEPTH = 10;
const parentIdOf = (task: Task): string | null => task.parentId ?? null;

/** A task with children, or with a goal row. Its children show inside it, not as cards of their own. */
export interface GoalEntry {
  readonly kind: "goal";
  readonly task: Task;
  /** The goal row (ADR-134), or null for a task that only has subtasks. */
  readonly goal: Goal | null;
  readonly children: ReadonlyArray<Task>;
  readonly done: number;
  readonly total: number;
  readonly needsYou: number;
  readonly failed: number;
}
export interface PlainEntry {
  readonly kind: "task";
  readonly task: Task;
}
export type BoardEntry = GoalEntry | PlainEntry;

/**
 * Goal cards and plain cards, newest first. `visible` is what the filters keep, `all` is every task.
 * A child folds into its goal only when the goal is itself in `visible` and is not folded (so a
 * grandchild still shows). A missing, hidden or looping parent leaves the child as a plain card.
 * The goal lists all its children from `all`, so a filter never drops a subtask from its goal.
 * A task with a goal row is a goal even with no children (a manager that is still planning).
 */
export function groupGoals(
  visible: ReadonlyArray<Task>,
  all: ReadonlyArray<Task>,
  goals: ReadonlyArray<Goal> = [],
): ReadonlyArray<BoardEntry> {
  const goalRows = goalsByTask(goals);
  const byId = new Map(visible.map((task) => [task.id, task]));
  const isFolded = (task: Task, depth = 0): boolean => {
    const up = parentIdOf(task);
    const parent = up === null || up === task.id || depth >= MAX_DEPTH ? undefined : byId.get(up);
    if (!parent) return false;
    // Corrupt data: a parent that lists this task as a descendant is a loop.
    if (!subtasksOf(all, parent.id).some((child) => child.id === task.id)) return false;
    return !isFolded(parent, depth + 1);
  };
  return visible
    .filter((task) => !isFolded(task))
    .toSorted(newest)
    .map((task): BoardEntry => {
      const children = subtasksOf(all, task.id);
      const goal = goalRows.get(task.id) ?? null;
      if (children.length === 0 && goal === null) return { kind: "task", task };
      const count = (state: TaskState) => children.filter((child) => child.state === state).length;
      return { kind: "goal", task, goal, children, done: count("done"), total: children.length, needsYou: count("needs-you"), failed: count("failed") };
    });
}

/** The entries of each state lane, in lane order. Empty lanes stay. */
export const goalLanes = (visible: ReadonlyArray<Task>, all: ReadonlyArray<Task>, goals: ReadonlyArray<Goal> = []) => {
  const entries = groupGoals(visible, all, goals);
  return LANES.map((lane) => ({ lane, entries: entries.filter((entry) => entry.task.state === lane) }));
};

export interface AgentLaneTask {
  readonly task: Task;
  /** The goal this task belongs to, or null. */
  readonly goal: Task | null;
}
export interface AgentLane {
  /** The agent id, or null for the "No agent" lane. */
  readonly agent: Agent | null;
  readonly isManager: boolean;
  readonly tasks: ReadonlyArray<AgentLaneTask>;
}

/**
 * One lane per agent: managers (agents others report to) first, then by name.
 * With `agentId` set only that agent has a lane. A last "No agent" lane holds tasks of nobody
 * or of a removed agent, and shows only when it has tasks.
 */
export function agentLanes(
  visible: ReadonlyArray<Task>,
  agents: ReadonlyArray<Agent>,
  all: ReadonlyArray<Task>,
  agentId: string | null = null,
): ReadonlyArray<AgentLane> {
  const managers = new Set(agents.map((agent) => agent.reportsTo).filter((id) => id !== null));
  const ids = new Set(agents.map((agent) => agent.id));
  const mine = (id: string | null) =>
    visible
      .filter((task) => task.agentId === id)
      .toSorted(newest)
      .map((task) => ({ task, goal: goalOf(all, task) }));
  const lanes = agents
    .filter((agent) => agentId === null || agent.id === agentId)
    .map((agent): AgentLane => ({ agent, isManager: managers.has(agent.id), tasks: mine(agent.id) }))
    .toSorted((a, b) => Number(b.isManager) - Number(a.isManager) || a.agent!.name.localeCompare(b.agent!.name));
  const orphans = visible
    .filter((task) => task.agentId === null || !ids.has(task.agentId))
    .toSorted(newest)
    .map((task) => ({ task, goal: goalOf(all, task) }));
  return orphans.length > 0 && agentId === null ? [...lanes, { agent: null, isManager: false, tasks: orphans }] : lanes;
}

function goalOf(all: ReadonlyArray<Task>, task: Task): Task | null {
  const up = parentIdOf(task);
  const parent = up === null ? undefined : all.find((row) => row.id === up);
  return parent && subtasksOf(all, parent.id).some((child) => child.id === task.id) ? parent : null;
}
