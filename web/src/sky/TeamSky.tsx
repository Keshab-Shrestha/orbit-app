import { useMemo, useState, type ComponentProps } from "react";
import { Button } from "../components/ui/button";
import { LiveTeam } from "../orbit/helpers/LiveTeam";
import { SkyView } from "./SkyView";
import type { SkyItem } from "./skyLayout";
import { teamSystems } from "./teams";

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
          <SkyView systems={systems} label="Live team" center="Orbit" maxRows={6} onOpen={(id) => id && open(id)} />
        </div>
      )}
    </>
  );
}
