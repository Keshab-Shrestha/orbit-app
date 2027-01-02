import { useMemo, type ReactNode } from "react";

import { craftKind } from "../../sky/craftKind";
import { nameHue } from "../../sky/hues";
import type { Agent } from "../api";
import { CanvasSurface } from "../automations/CanvasSurface";
import { boundsOf, type Point, type Rect, type Size, type Transform } from "../automations/geometry";
import { useCanvasSize, useSizedViewport } from "../automations/useViewport";
import { BotFace, Face } from "./BotFace";
import type { CrewActions } from "./CrewBoard";
import { DESK_WORDS, type Crew, type DeskState } from "./crewModel";
import type { Manager, Team } from "./managerClient";
import { botLine, botState } from "./useBots";
import "./crew.css";

const W = 190, H = 62, GAP = 18, ROW = 150;
/** Workers of one project stand in this many columns at most, and free workers in this many. */
const COLUMNS = 3, FREE_COLUMNS = 6;

interface Node extends Point { readonly id: string; readonly kind: "you" | "bot" | "project" | "worker" }
interface Link { readonly from: string; readonly to: string; readonly look: "lead" | "helps" | "worked" | "working" }

/** You stand at the top, then the bots, their projects, and the workers of each project. A worker of two projects stands under the first one. */
function layout(crew: Crew, team: Team, agents: ReadonlyArray<Agent>) {
  const nodes = new Map<string, Node>();
  const links: Link[] = [];
  const add = (id: string, kind: Node["kind"], x: number, y: number) => nodes.set(id, { id, kind, x, y });
  let left = 0;
  for (const { bot, workers, desks } of crew.rooms) {
    const project = `p:${bot.project}`;
    const own = [...workers].filter((id) => !nodes.has(`w:${id}`));
    const columns = Math.max(1, Math.min(COLUMNS, Math.ceil(Math.sqrt(own.length))));
    const width = columns * (W + GAP);
    add(project, "project", left + (width - GAP - W) / 2, 2 * ROW);
    own.forEach((id, index) => add(`w:${id}`, "worker", left + (index % columns) * (W + GAP), 3 * ROW + Math.floor(index / columns) * (H + GAP)));
    const busy = new Set(desks.filter((desk) => desk.state === "working").map((desk) => desk.agent));
    for (const id of workers) links.push({ from: project, to: `w:${id}`, look: busy.has(id) ? "working" : "worked" });
    left += width + GAP;
  }
  // Each bot stands above the middle of its projects, and no two bots share a place.
  const wanted = team.managers.map((manager) => {
    const rows = team.assignments.filter((row) => row.manager === manager.id && nodes.has(`p:${row.project}`));
    for (const row of rows) links.push({ from: `b:${manager.id}`, to: `p:${row.project}`, look: row.lead ? "lead" : "helps" });
    if (rows.some((row) => row.lead)) links.push({ from: "you", to: `b:${manager.id}`, look: "lead" });
    return { manager, x: rows.length ? rows.reduce((sum, row) => sum + nodes.get(`p:${row.project}`)!.x, 0) / rows.length : Infinity };
  }).sort((a, b) => a.x - b.x);
  let next = -Infinity;
  for (const { manager, x } of wanted) {
    const at = Math.max(x === Infinity ? (next === -Infinity ? 0 : next) : x, next);
    add(`b:${manager.id}`, "bot", at, ROW);
    next = at + W + GAP;
  }
  const placed = [...nodes.values()];
  const middle = placed.length ? (Math.min(...placed.map((node) => node.x)) + Math.max(...placed.map((node) => node.x))) / 2 : 0;
  add("you", "you", middle, 0);
  const free = agents.filter((agent) => !nodes.has(`w:${agent.id}`) && !team.managers.some((manager) => manager.agentId === agent.id));
  const top = Math.max(...[...nodes.values()].map((node) => node.y)) + H + 90;
  const start = middle + W / 2 - (Math.min(FREE_COLUMNS, free.length) * (W + GAP) - GAP) / 2;
  free.forEach((agent, index) => add(`w:${agent.id}`, "worker", start + (index % FREE_COLUMNS) * (W + GAP), top + Math.floor(index / FREE_COLUMNS) * (H + GAP)));
  return { nodes, links, label: free.length ? { x: start, y: top - 30 } : null };
}

/** Shows all of it when that stays readable. A small screen starts at you, at the top. */
const MIN_SCALE = 0.5;
function fit(bounds: Rect, view: Size): Transform {
  const k = Math.max(MIN_SCALE, Math.min(1, (view.width - 48) / bounds.width, (view.height - 90) / bounds.height));
  return { k, x: (view.width - bounds.width * k) / 2 - bounds.x * k, y: 24 - bounds.y * k };
}

const path = (from: Point, to: Point) => {
  const x1 = from.x + W / 2, y1 = from.y + H, x2 = to.x + W / 2, y2 = to.y, bend = (y2 - y1) / 2;
  return `M${x1} ${y1}C${x1} ${y1 + bend} ${x2} ${y2 - bend} ${x2} ${y2}`;
};

/** Who works for whom: you, your bots, their projects and the workers, joined by lines. */
export function CrewSky({ crew, team, agents, actions }: { readonly crew: Crew; readonly team: Team; readonly agents: ReadonlyArray<Agent>; readonly actions: CrewActions }) {
  const { nodes, links, label } = useMemo(() => layout(crew, team, agents), [crew, team, agents]);
  const all = [...nodes.values()];
  const canvas = useCanvasSize();
  const viewport = useSizedViewport(canvas, all.map((node) => node.id).join(), boundsOf(all.map(({ x, y }) => ({ x, y, width: W, height: H }))), fit);
  const managers = new Map(team.managers.map((manager) => [manager.id, manager]));
  const rooms = new Map(crew.rooms.map((room) => [room.bot.project, room]));
  const desks = new Map([...crew.rooms.flatMap((room) => room.desks), ...crew.elsewhere, ...crew.free].map((desk) => [desk.agent, desk]));
  const people = new Map(agents.map((agent) => [agent.id, agent]));
  const card = (node: Node, face: ReactNode, name: string, detail: string, state: DeskState | undefined, onClick: () => void) => (
    <button key={node.id} type="button" className="sky-node" data-kind={node.kind} data-state={state} data-dim={!actions.isFound(name) || undefined} style={{ left: node.x, top: node.y, width: W, height: H }}
      title={`${name}. ${detail}`} onPointerDown={(event) => event.stopPropagation()} onClick={onClick}>
      {face}<span><b>{name}</b><small>{detail}</small></span>
    </button>
  );
  const leadRoom = (manager: Manager) => crew.rooms.find((room) => room.lead?.id === manager.id);
  return (
    <div className="sky-canvas">
      <CanvasSurface viewport={viewport} testId="crew-sky" layerTestId="crew-sky-layer">
        <svg width="1" height="1" aria-hidden>
          {links.map(({ from, to, look }) => <path key={`${from} ${to}`} data-look={look} d={path(nodes.get(from)!, nodes.get(to)!)} />)}
        </svg>
        {label && <p style={{ left: label.x, top: label.y }}>Workers with no project yet</p>}
        {all.map((node) => {
          const id = node.id.slice(2);
          if (node.kind === "you") return <div key="you" className="sky-node" data-kind="you" style={{ left: node.x, top: node.y, width: W, height: H }}><span><b>You</b><small>CEO</small></span></div>;
          if (node.kind === "bot") {
            const manager = managers.get(id)!, room = leadRoom(manager);
            const helps = crew.rooms.some((row) => row.helpers.some((helper) => helper.manager.id === id));
            return card(node, room ? <BotFace bot={room.bot} size={36} mood="awake" /> : <Face kind="bot" hue={nameHue(manager.name)} size={36} mood="awake" />,
              manager.name, room ? "Lead bot" : helps ? "Helper bot" : "No project yet", undefined, () => actions.openBot(id));
          }
          if (node.kind === "project") {
            const { bot } = rooms.get(id)!, state = botState(bot);
            return card(node, null, bot.projectName, botLine(bot) ?? "No open work", state === "idle" ? undefined : state, () => actions.talk(id));
          }
          const agent = people.get(id)!, desk = desks.get(id), state = desk?.state ?? "idle";
          return card(node, <Face kind={craftKind(agent.role)} hue={nameHue(agent.name)} size={30} mood={state === "working" ? "working" : "still"} />,
            agent.name, state === "idle" ? agent.role : `${DESK_WORDS[state]}${desk!.detail === agent.role ? "" : `: ${desk!.detail}`}`, state === "idle" ? undefined : state, () => actions.openWorker(id));
        })}
      </CanvasSurface>
      <ul className="sky-lines" aria-label="Lines"><li data-look="lead">Leads</li><li data-look="helps">Helps</li><li data-look="worked">Worked for</li><li data-look="working">Works now</li></ul>
    </div>
  );
}
