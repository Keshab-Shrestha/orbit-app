import type { Agent, Task } from "../orbit/api";
import type { AgentLoad } from "../orbit/helpers/agentLoad";
import { craftKind, type CraftShape } from "./craftKind";
import { HUES, nameHue } from "./hues";
import type { SkyItem, SkySystem } from "./skyLayout";

type Team = Omit<SkySystem, "hue">;

const craftOf = (agent: Agent): CraftShape => (agent.tier === "manager" || agent.tier === "ceo" ? "station" : craftKind(agent.role));

function toItem(agent: Agent, tasks: ReadonlyArray<Task>, loads: ReadonlyMap<string, AgentLoad>): SkyItem {
  const own = tasks.filter((task) => task.agentId === agent.id);
  const running = own.find((task) => task.state === "running");
  const waiting = own.find((task) => task.state === "needs-you");
  const isWorking = agent.status !== "paused" && (agent.status === "working" || loads.get(agent.id)?.active);
  const who = { id: agent.id, name: agent.name, craft: craftOf(agent) } as const;
  if (waiting) return { ...who, detail: waiting.title, state: "waiting" };
  if (isWorking || running) return { ...who, detail: running?.title ?? agent.role, state: "working" };
  if (agent.status === "failed") return { ...who, detail: agent.role, state: "failed" };
  return { ...who, detail: agent.status === "paused" ? "Paused · " + agent.role : agent.role, state: "idle" };
}

/** Each manager is a station with its crew. Agents without a manager stand alone. */
export function teamSystems(agents: ReadonlyArray<Agent>, tasks: ReadonlyArray<Task>, loads: ReadonlyMap<string, AgentLoad>): Array<Team & { readonly hue: number }> {
  const ids = new Set(agents.map((agent) => agent.id));
  const chief = agents.find((agent) => agent.tier === "ceo");
  const isTop = (agent: Agent) => !agent.reportsTo || !ids.has(agent.reportsTo) || agent.reportsTo === chief?.id;
  // A report of a report joins the team of the top manager, so no agent is left out.
  const topOf = (agent: Agent): string => {
    const seen = new Set<string>();
    let current = agent;
    while (!isTop(current) && !seen.has(current.id)) {
      seen.add(current.id);
      current = agents.find((other) => other.id === current.reportsTo) ?? current;
    }
    return current.id;
  };
  const leaders = agents.filter((agent) => agent !== chief && isTop(agent));
  const led = new Map(leaders.map((leader) => [leader.id, agents.filter((a) => a !== chief && a.id !== leader.id && topOf(a) === leader.id)]));
  const teams = leaders.filter((leader) => leader.tier === "manager" || led.get(leader.id)!.length > 0);
  const alone = leaders.filter((leader) => !teams.includes(leader));
  const systems = teams.map((leader): Team => ({
    ...toItem(leader, tasks, loads),
    items: led.get(leader.id)!.map((agent) => toItem(agent, tasks, loads)),
  }));
  const single = alone.map((agent) => ({ ...toItem(agent, tasks, loads), items: [] }));
  const free: Team[] = alone.length > 3 ? [{ id: "", name: "Independent", detail: alone.length + " agents", state: "idle", items: single }] : single;
  return [...systems, ...free].map((team, index) => ({ ...team, hue: HUES[index % HUES.length]! }));
}

/** How an agent looks: the shape shows its work and the color shows its team. */
export interface AgentLook {
  readonly craft: CraftShape;
  readonly hue: number;
}

/** The look of each agent, so an agent is the same craft on each page. */
export function agentLooks(agents: ReadonlyArray<Agent>): ReadonlyMap<string, AgentLook> {
  const chiefs = agents.filter((agent) => agent.tier === "ceo").map((agent) => [agent.id, { craft: craftOf(agent), hue: nameHue(agent.name) }] as const);
  const crew = teamSystems(agents, [], new Map()).flatMap((team) =>
    [team, ...team.items].flatMap((item) => (item.craft ? [[item.id, { craft: item.craft, hue: team.hue }] as const] : [])));
  return new Map([...chiefs, ...crew]);
}
