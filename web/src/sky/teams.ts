import type { Agent } from "../orbit/api";
import { craftKind, type CraftShape } from "./craftKind";
import { nameHue } from "./hues";

/** How a worker looks: the shape shows its work. The color is its own. */
export interface AgentLook {
  readonly craft: CraftShape;
  readonly hue: number;
}

export const agentLook = (agent: Pick<Agent, "name" | "role">): AgentLook => ({ craft: craftKind(agent.role), hue: nameHue(agent.name) });

/** The look of each worker, so a worker is the same craft on each page. */
export const agentLooks = (agents: ReadonlyArray<Agent>): ReadonlyMap<string, AgentLook> => new Map(agents.map((agent) => [agent.id, agentLook(agent)]));
