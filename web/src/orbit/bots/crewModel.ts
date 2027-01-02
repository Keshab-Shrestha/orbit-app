import type { Agent } from "../api";
import type { WorkerState } from "../helpers/workerState";
import type { Manager, Team } from "./managerClient";
import { jobState, type Bot, type BotPart } from "./useBots";

export type DeskState = "working" | "waiting" | "failed" | "next" | "idle";
export interface Desk {
  /** The id of the worker, or null when it left the crew. */
  readonly agent: string | null;
  readonly name: string;
  readonly role: string;
  readonly state: DeskState;
  /** What it does, or what it is. */
  readonly detail: string;
}
/** One project: the bots that lead and help, and the workers with open work in it. */
export interface Room {
  readonly bot: Bot;
  readonly lead: Manager | undefined;
  readonly helpers: ReadonlyArray<{ readonly manager: Manager; readonly state: DeskState }>;
  readonly desks: ReadonlyArray<Desk>;
  /** Plans that wait for the owner. */
  readonly plans: number;
  /** All workers of the approved jobs that Orbit still lists, by id. */
  readonly workers: ReadonlySet<string>;
}
export interface Crew {
  readonly rooms: ReadonlyArray<Room>;
  /** Workers that are busy outside the jobs of a bot. */
  readonly elsewhere: ReadonlyArray<Desk>;
  readonly free: ReadonlyArray<Desk>;
  readonly freeBots: ReadonlyArray<Manager>;
}

export const DESK_WORDS: Readonly<Record<DeskState, string>> = { working: "Working", waiting: "Needs you", failed: "Stopped", next: "Up next", idle: "Free" };
/** The states that wait for the owner. */
export const needsOwner = (state: DeskState): boolean => state === "waiting" || state === "failed";

const partDesk = (part: BotPart): DeskState => (part.retrying || part.state === "running" ? "working" : part.state === "needs_attention" ? "failed" : "next");
const ORDER: ReadonlyArray<DeskState> = ["failed", "waiting", "working", "next", "idle"];
const first = (a: DeskState, b: DeskState) => ORDER.indexOf(a) - ORDER.indexOf(b);
const WORKER_STATES: Readonly<Record<WorkerState, DeskState>> = { Working: "working", "Needs you": "waiting", Failed: "failed", Paused: "idle", Available: "idle" };

export function crewOf(bots: ReadonlyArray<Bot>, team: Team, agents: ReadonlyArray<Agent>, states: ReadonlyMap<string, WorkerState>): Crew {
  const byId = new Map(team.managers.map((manager) => [manager.id, manager]));
  const agentById = new Map(agents.map((agent) => [agent.id, agent]));
  // A helper works through an agent of its own. It shows once, as a bot.
  const botAgents = new Set(team.managers.flatMap((manager) => manager.agentId ?? []));
  const inRoom = new Set<string>();
  const rooms = bots.map((bot): Room => {
    const rows = team.assignments.filter((row) => row.project === bot.project);
    // A plan that waits has no one at work yet.
    const parts = bot.jobs.filter((job) => job.open && job.status === "approved").flatMap((job) => job.parts)
      .filter((part) => part.state !== "completed").toSorted((a, b) => first(partDesk(a), partDesk(b)));
    const stateOf = (agent: string | undefined): DeskState => {
      const part = parts.find((row) => row.agent === agent);
      return part ? partDesk(part) : "idle";
    };
    const desks = new Map<string, Desk>();
    for (const part of parts) {
      if (botAgents.has(part.agent) || desks.has(part.agent)) continue;
      const agent = agentById.get(part.agent);
      inRoom.add(part.agent);
      desks.set(part.agent, { agent: agent?.id ?? null, name: agent?.name ?? part.name, role: agent?.role ?? "", state: partDesk(part), detail: part.title });
    }
    return {
      bot, lead: byId.get(rows.find((row) => row.lead)?.manager ?? ""), desks: [...desks.values()],
      helpers: rows.filter((row) => !row.lead).flatMap((row) => byId.get(row.manager) ?? []).map((manager) => ({ manager, state: stateOf(manager.agentId) })),
      plans: bot.jobs.filter((job) => jobState(job) === "waiting").length,
      workers: new Set(bot.jobs.filter((job) => job.status === "approved").flatMap((job) => job.parts.map((part) => part.agent)).filter((id) => agentById.has(id) && !botAgents.has(id))),
    };
  });
  const rest = agents.filter((agent) => !botAgents.has(agent.id) && !inRoom.has(agent.id)).map((agent): Desk => {
    const state = states.get(agent.id) ?? "Available";
    return { agent: agent.id, name: agent.name, role: agent.role, state: WORKER_STATES[state], detail: state === "Paused" ? "Paused" : agent.role };
  });
  const placed = new Set(team.assignments.map((row) => row.manager));
  return {
    rooms, elsewhere: rest.filter((desk) => desk.state !== "idle"), free: rest.filter((desk) => desk.state === "idle"),
    freeBots: team.managers.filter((manager) => !placed.has(manager.id)),
  };
}

/** Rooms that need the owner come first, then rooms at work. The others keep their order. */
export function roomRank(room: Room): number {
  const states = [...room.desks, ...room.helpers].map((row) => row.state);
  return room.plans > 0 || states.some(needsOwner) ? 0 : states.includes("working") ? 1 : room.desks.length > 0 || states.includes("next") ? 2 : 3;
}
