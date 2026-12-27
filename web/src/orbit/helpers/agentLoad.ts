import type { Agent, Task } from "../api";

/** The real load of one agent: its active task runs against its limit. */
export interface AgentLoad {
  readonly active: number;
  readonly max: number;
  readonly state: "available" | "working" | "busy";
}

/** Active runs are the tasks of the agent whose latest run is active (`activeTaskIds`). */
export function agentLoad(
  agent: Pick<Agent, "id" | "maxRuns">,
  tasks: ReadonlyArray<Pick<Task, "id" | "agentId">>,
  activeTaskIds: ReadonlySet<string>,
): AgentLoad {
  const active = tasks.filter((task) => task.agentId === agent.id && activeTaskIds.has(task.id)).length;
  const max = agent.maxRuns;
  return { active, max, state: active === 0 ? "available" : active >= max ? "busy" : "working" };
}
