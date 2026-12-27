import type { Agent, Task, TaskState } from "../api";
import { LANES } from "./transitions";

export interface BoardFilter {
  /** An agent id, or null for every agent. */
  readonly agentId: string | null;
  readonly query: string;
}

/** Keeps tasks of the chosen agent whose title, detail, labels or agent name hold the query. */
export function filterTasks(
  tasks: ReadonlyArray<Task>,
  agents: ReadonlyArray<Agent>,
  filter: BoardFilter,
): ReadonlyArray<Task> {
  const needle = filter.query.trim().toLowerCase();
  return tasks.filter((task) => {
    if (filter.agentId !== null && task.agentId !== filter.agentId) return false;
    if (needle === "") return true;
    const agent = agents.find((candidate) => candidate.id === task.agentId)?.name ?? "";
    return [task.title, task.detail, agent, ...task.labels].some((text) =>
      text.toLowerCase().includes(needle),
    );
  });
}

/** One entry per lane, in lane order, newest update first. Empty lanes stay in the result. */
export function groupByLane(
  tasks: ReadonlyArray<Task>,
): ReadonlyArray<{ readonly lane: TaskState; readonly tasks: ReadonlyArray<Task> }> {
  return LANES.map((lane) => ({
    lane,
    tasks: [...tasks]
      .filter((task) => task.state === lane)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  }));
}
