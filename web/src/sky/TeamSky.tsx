import { useMemo, useState, type ComponentProps } from "react";
import { Button } from "../components/ui/button";
import type { Agent, Task } from "../orbit/api";
import type { AgentLoad } from "../orbit/helpers/agentLoad";
import { LiveTeam } from "../orbit/helpers/LiveTeam";
import { SkyView } from "./SkyView";
import type { SkyItem, SkySystem } from "./skyLayout";

function toItem(agent: Agent, tasks: ReadonlyArray<Task>, loads: ReadonlyMap<string, AgentLoad>): SkyItem {
  const own = tasks.filter((task) => task.agentId === agent.id);
  const running = own.find((task) => task.state === "running");
  const waiting = own.find((task) => task.state === "needs-you");
  const isWorking = agent.status !== "paused" && (agent.status === "working" || loads.get(agent.id)?.active);
  if (waiting) return { id: agent.id, name: agent.name, detail: "Needs you: " + waiting.title, state: "waiting" };
  if (isWorking || running)
    return { id: agent.id, name: agent.name, detail: running?.title ?? agent.role, state: "working" };
  if (agent.status === "failed") return { id: agent.id, name: agent.name, detail: "Failed · " + agent.role, state: "failed" };
  return { id: agent.id, name: agent.name, detail: agent.status === "paused" ? "Paused · " + agent.role : agent.role, state: "idle" };
}

/** Managers become small planets, their reports become moons. Agents without a manager stand alone. */
export function teamSystems(agents: ReadonlyArray<Agent>, tasks: ReadonlyArray<Task>, loads: ReadonlyMap<string, AgentLoad>): SkySystem[] {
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
  const systems = teams.map((leader): SkySystem => ({
    ...toItem(leader, tasks, loads),
    items: led.get(leader.id)!.map((agent) => toItem(agent, tasks, loads)),
  }));
  return alone.length > 3
    ? [...systems, { id: "", name: "Independent", detail: alone.length + " agents", state: "idle", items: alone.map((a) => toItem(a, tasks, loads)) }]
    : [...systems, ...alone.map((agent): SkySystem => ({ ...toItem(agent, tasks, loads), items: [] }))];
}

export function TeamSky(props: ComponentProps<typeof LiveTeam>) {
  const { agents, tasks, loads, open } = props;
  const [view, setView] = useState<"sky" | "chart">("sky");
  const systems = useMemo(() => teamSystems(agents, tasks, loads), [agents, tasks, loads]);
  const all = systems.flatMap((system) => [system, ...system.items]);
  const count = (state: SkyItem["state"]) => all.filter((item) => item.state === state).length;
  const chief = agents.find((agent) => agent.tier === "ceo");
  return (
    <>
      <div className="sky-bar">
        <div className="sky-choice" role="group" aria-label="Team view">
          <button type="button" aria-pressed={view === "sky"} onClick={() => setView("sky")}>Sky</button>
          <button type="button" aria-pressed={view === "chart"} onClick={() => setView("chart")}>Chart and tasks</button>
        </div>
        <span className="sky-key" data-state="working">{count("working")} working</span>
        <span className="sky-key" data-state="waiting">{count("waiting")} need you</span>
        <span className="sky-key">{count("idle")} free</span>
        {chief && <Button size="orbit" variant="outline" onClick={() => open(chief.id)}>{chief.name} · CEO</Button>}
      </div>
      {view === "chart" ? <LiveTeam {...props} /> : (
        <div className="sky-room">
          <SkyView systems={systems} label="Live team" center="Orbit" onOpen={(id) => id && open(id)} />
        </div>
      )}
    </>
  );
}
