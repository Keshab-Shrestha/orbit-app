import { useMemo } from "react";

import type { Agent, Task } from "../api";
import { agentLoad, type AgentLoad } from "./agentLoad";
import { useTaskRunViews } from "./useTaskRunViews";

/** The load of each agent, from the run views (already loaded) and the tasks the page already holds. No extra polling. */
export function useAgentLoads(agents: ReadonlyArray<Agent>, tasks: ReadonlyArray<Task>): ReadonlyMap<string, AgentLoad> {
  const { byTask } = useTaskRunViews();
  return useMemo(() => {
    const activeTaskIds = new Set([...byTask].filter(([, info]) => info.view.active).map(([taskId]) => taskId));
    return new Map(agents.map((agent) => [agent.id, agentLoad(agent, tasks, activeTaskIds)]));
  }, [agents, tasks, byTask]);
}
