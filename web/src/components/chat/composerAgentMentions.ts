import type { Agent } from "../../orbit/api";
import type { ComposerCommandItem } from "./ComposerCommandMenu";

const MAX_AGENT_ITEMS = 6;

type ComposerAgentItem = Extract<ComposerCommandItem, { type: "agent" }>;

/** Active agents whose name starts with, or contains, the text after the @. Names that start with it come first. */
export function matchComposerAgentItems(agents: ReadonlyArray<Agent>, query: string): ComposerAgentItem[] {
  const needle = query.trim().toLowerCase();
  const rank = (agent: Agent): number => {
    const name = agent.name.toLowerCase();
    if (needle === "" || name.startsWith(needle)) return 0;
    return name.includes(needle) ? 1 : 2;
  };
  return agents
    .filter((agent) => agent.status !== "paused" && rank(agent) < 2)
    .toSorted((a, b) => rank(a) - rank(b))
    .slice(0, MAX_AGENT_ITEMS)
    .map((agent) => ({
      id: `agent:${agent.id}`,
      type: "agent",
      agentName: agent.name,
      label: agent.name,
      description: [agent.role || "Orbit agent", ...(agents.some(other => other.id !== agent.id && other.name.toLowerCase() === agent.name.toLowerCase()) ? [agent.id] : [])].join(" · "),
    }));
}
