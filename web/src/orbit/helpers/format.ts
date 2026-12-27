import type { AgentLoad } from "./agentLoad";
import type { Agent, AgentStatus, TaskState } from "../api";
import type { OrbitStatusTone } from "../ui";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "now", "5 m", "3 h", "2 d". Future times count as "now". */
export function age(iso: string, now: Date): string {
  const ms = now.getTime() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < MINUTE) return "now";
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)} m`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)} h`;
  return `${Math.floor(ms / DAY)} d`;
}

/** "now" or "3 h ago". */
export function ago(iso: string, now: Date): string {
  const value = age(iso, now);
  return value === "now" ? value : `${value} ago`;
}

export interface Tone {
  readonly tone: OrbitStatusTone;
  readonly label: string;
}

const TASK_TONE: Readonly<Record<TaskState, Tone>> = {
  "needs-you": { tone: "warn", label: "Needs you" },
  queued: { tone: "idle", label: "Queued" },
  running: { tone: "live", label: "Running" },
  held: { tone: "idle", label: "Quiet" },
  done: { tone: "success", label: "Done" },
  failed: { tone: "danger", label: "Failed" },
};
export const taskTone = (state: TaskState): Tone => TASK_TONE[state];

const AGENT_TONE: Readonly<Record<AgentStatus, Tone>> = {
  idle: { tone: "success", label: "Available" },
  working: { tone: "live", label: "Working" },
  paused: { tone: "idle", label: "Paused" },
  failed: { tone: "danger", label: "Failed" },
};

/** The chip of an agent. Paused and Failed come from the stored status; else the real load shows. */
export function agentChip(status: AgentStatus, load?: AgentLoad | undefined): Tone {
  if (status === "paused" || status === "failed" || load === undefined) return AGENT_TONE[status];
  if (load.state === "busy") return { tone: "warn", label: `Busy · ${load.active} of ${load.max}` };
  if (load.state === "working") return { tone: "live", label: `Working · ${load.active} of ${load.max}` };
  return AGENT_TONE[status === "working" ? "working" : "idle"];
}

export function agentName(agents: ReadonlyArray<Agent>, id: string | null): string {
  if (id === null) return "Nobody yet";
  return agents.find((agent) => agent.id === id)?.name ?? "Removed agent";
}

/** "12.4k" for a token count. */
export function compactCount(value: number): string {
  if (value < 1000) return String(value);
  return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`;
}
