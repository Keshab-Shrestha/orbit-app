import type { InternalWorker, WorkerControl } from "./internalWorkers.ts";

// A binary byte on a dedicated, optional descriptor. Never parse plugin stdout.
export const pluginProgress = {
  version: 1,
  controlVariable: "ORBIT_CONTROL_FD",
  controlProtocol: "Send A once to opt in. Echo P or R only after pausing or resuming. Send U on refusal.",
  descriptorVariable: "ORBIT_PROGRESS_FD",
  encoding: "One unsigned byte from 0 through 100 for percent, 101 for waiting, 102 for idle",
  waiting: 101,
  idle: 102,
} as const;

export const extensionSlots = [
  "sidebar",
  "composer",
  "chat-card",
  "home",
  "inspector",
  "settings",
  "voice",
] as const;
export type ExtensionSlot = (typeof extensionSlots)[number];
export interface ExtensionContribution {
  readonly id: `${string}.${string}`;
  readonly version: number;
  readonly slot: ExtensionSlot;
  readonly permissions: readonly ("summary.read" | "workers.read" | "workers.control")[];
}
export const workerCommands = {
  inspect: { permission: "workers.read", example: "Read worker details", confirmation: false },
  history: { permission: "workers.read", example: "Read worker history", confirmation: false },
  follow: { permission: "workers.read", example: "Follow worker", confirmation: false },
  pause: { permission: "workers.control", example: "Pause worker", confirmation: true },
  resume: { permission: "workers.control", example: "Resume worker", confirmation: true },
  stop: { permission: "workers.control", example: "Stop plugin process", confirmation: true },
} as const;
export function availableWorkerActions(
  worker: InternalWorker,
  operate: boolean,
): WorkerControl["action"][] {
  if (!operate || worker.mode === "listener") return [];
  const toggle = worker.paused ? "resume" : "pause";
  if (worker.mode !== "process") return [toggle];
  if (!worker.running || worker.contactLost || worker.events[0]?.kind === "stopping") return [];
  if (worker.remoteActions) return worker.transition ? [] :
    worker.remoteActions.filter(action => action === toggle || action === "stop");
  return worker.canSuspend && !worker.transition ? [toggle, "stop"] : ["stop"];
}
export function workerCatalog(worker: InternalWorker, operate: boolean) {
  return (
    ["inspect", "history", "follow", ...availableWorkerActions(worker, operate)] as const
  ).map((action) => ({
    ...workerCommands[action],
    action,
    id: worker.id,
    revision: worker.revision,
  }));
}

// The host validates a contribution before exposing any live data. Layouts are data only.
export const homeWidgets = ["Task totals", "Workload bars", "Git activity", "Worker health", "Blocked agents", "Failed assignments"] as const;
export type HomeWidget = (typeof homeWidgets)[number];
export function homeExtension(widgets: readonly HomeWidget[]) {
  return {
    id: "orbit.home",
    version: 1,
    slot: "home",
    permissions: ["summary.read"],
    widgets,
  } as const;
}
export function parseHomeExtension(value: unknown): HomeWidget[] | null {
  if (!value || typeof value !== "object") return null;
  const entry = value as Record<string, unknown>;
  if (
    entry.id !== "orbit.home" ||
    entry.version !== 1 ||
    entry.slot !== "home" ||
    !Array.isArray(entry.permissions) ||
    entry.permissions.length !== 1 ||
    entry.permissions[0] !== "summary.read" ||
    Object.keys(entry).some(
      (key) => !["id", "version", "slot", "permissions", "widgets"].includes(key),
    )
  )
    return null;
  const widgets = entry.widgets;
  if (
    !Array.isArray(widgets) ||
    widgets.length > homeWidgets.length ||
    !widgets.every((widget) => homeWidgets.includes(widget)) ||
    new Set(widgets).size !== widgets.length
  )
    return null;
  return [...widgets];
}
