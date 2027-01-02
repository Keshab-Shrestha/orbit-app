import type { Agent, Task } from "../api";
import type { AgentLoad } from "./agentLoad";

export type WorkerState = "Paused" | "Needs you" | "Working" | "Failed" | "Available";

/** The state of each worker in one word. Every view of the Crew page reads it here, so a worker never shows two states. */
export function workerStates(agents: ReadonlyArray<Agent>, tasks: ReadonlyArray<Task>, loads: ReadonlyMap<string, AgentLoad>): ReadonlyMap<string, WorkerState> {
  const waiting = new Set(tasks.filter((task) => task.state === "needs-you").map((task) => task.agentId));
  return new Map(agents.map((agent) => [agent.id,
    agent.status === "paused" ? "Paused"
      : waiting.has(agent.id) ? "Needs you"
      : agent.status === "working" || loads.get(agent.id)?.active ? "Working"
      : agent.status === "failed" ? "Failed" : "Available"]));
}
