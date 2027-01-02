import { clearReceipts } from "../../orbit/setup/assignments";
import { updateOperation, clearOperations } from "../../orbit/setup/operations";
import { trackRequest } from "../../orbit/api/requestActivity";
import { useEffect, useSyncExternalStore } from "react";
import { macDesktop, computerName } from "../../lib/macDefaults";

type Snapshot = {
  disk: number | null;
  ram: number;
  chip: string;
  os: string;
  writable: boolean;
  database: boolean | null;
  configured: string[];
  commands: string[];
  apps: string[];
  speech: string;
  ollama: { models: { name: string; chat: boolean; bytes: number }[]; partial: boolean } | null;
  compatible: { port: number; models: string[] | null }[];
};
type State = {
  status: string;
  busy: boolean;
  checked?: number;
  data?: Snapshot;
  download?: {
    busy: boolean;
    job: { id: string; state: string; updated: number; percent: number | null } | null;
  };
  downloadError?: string;
  preference: string;
};
const key = "orbit.mac.memory.localModel";
let state: State = { busy: false, status: `Waiting for ${computerName}`, preference: "" };
let active: AbortController | undefined;
const listeners = new Set<() => void>();
function update(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export const useDiscovery = () =>
  useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
export function chooseLocal(name: string) {
  localStorage.setItem(key, name);
  update({ preference: name });
}
export async function setupRequest(action: string, signal?: AbortSignal, id?: string) {
  return trackRequest(action === "progress" ? "GET" : "POST", "/setup/" + action, async () => {
    const result = await fetch("/api/rag/mac-setup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, id }),
      signal: signal ?? null,
    });
    if (!result.ok) throw Error(`${computerName} setup unavailable`);
    return result.json();
  });
}
let ticket = 0;
let poll: number | undefined;
export async function transfer(
  action: "progress" | "pull" | "cancel",
  id?: string,
): Promise<string> {
  if (action === "cancel" && (!id || id !== state.download?.job?.id || !state.download.busy))
    return "Download changed. Check its status.";
  const seq = ++ticket;
  window.clearTimeout(poll);
  try {
    const result: NonNullable<State["download"]> = await setupRequest(
      action,
      AbortSignal.timeout(8000),
      id,
    );
    if (seq !== ticket) return "";
    const { busy, job } = result;
    const previous = state.download;
    update({ download: result, downloadError: "" });
    if (job) {
      const stop = () => transfer("cancel", job.id);
      updateOperation({
        id: "pull-" + job.id,
        title: "Download Qwen",
        owner: "Setup",
        boundary: `Ollama registry → this ${computerName}`,
        state: busy
          ? "Running"
          : job.state === "Ready"
            ? "Completed"
            : job.state.startsWith("Cancellation")
              ? "Interrupted"
              : "Failed",
        updated: job.updated,
        detail: job.state + (job.percent === null ? "" : " · " + job.percent + "% of layer"),
        stop: busy ? stop : undefined,
      });
    }
    if (busy) poll = window.setTimeout(() => void transfer("progress"), 1500);
    else if (previous?.busy) void scanMac();
    return job?.state ?? "No active download.";
  } catch {
    if (seq === ticket) {
      update({ downloadError: "Download status unavailable. Check permissions or reconnect." });
      const job = state.download?.job;
      if (job && state.download?.busy) {
        updateOperation({
          id: "pull-" + job.id,
          title: "Download Qwen",
          owner: "Setup",
          boundary: `Ollama registry → this ${computerName}`,
          state: "Interrupted",
          updated: job.updated,
          detail: "Connection lost. Rechecking status only.",
        });
        poll = window.setTimeout(() => void transfer("progress"), 5000);
      }
    }
    return "Download status unavailable.";
  }
}
function scanStatus() {
  updateOperation({
    id: "scan",
    owner: "Setup",
    title: "Provider discovery",
    state: state.busy
      ? "Running"
      : state.status === "Scan stopped"
        ? "Cancelled"
        : state.status.startsWith("Check failed")
          ? "Failed"
          : "Completed",
    updated: Date.now(),
    boundary: `This ${computerName} · loopback only`,
    detail: state.status,
    stop: state.busy ? stopScan : undefined,
  });
}
export function stopScan() {
  active?.abort();
  active = undefined;
  if (state.busy) {
    update({ busy: false, status: "Scan stopped" });
    scanStatus();
  }
  return state.status;
}
export async function scanMac() {
  if (!macDesktop || active) return state.status;
  const request = new AbortController();
  active = request;
  update({ busy: true, status: `Checking this ${computerName}…` });
  scanStatus();
  try {
    const data: Snapshot = await setupRequest(
      "scan",
      AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
    );
    if (active === request)
      update({ busy: false, status: `Checked this ${computerName}`, data, checked: Date.now() });
  } catch {
    if (active === request)
      update({ busy: false, status: "Check failed. Reconnect to Orbit and retry." });
  }
  if (active === request) {
    active = undefined;
    scanStatus();
  }
  return state.status;
}
export function MacDiscovery() {
  useEffect(() => {
    if (!macDesktop) return;
    update({ preference: localStorage.getItem(key) ?? "" });
    void scanMac();
    void transfer("progress");
    // Also notice installs and services starting while the window stays in front.
    const repeat = window.setInterval(() => {
      if (
        !document.hidden &&
        state.status !== "Scan stopped" &&
        Date.now() - (state.checked ?? 0) > 120000
      )
        void scanMac();
    }, 120000);
    const refresh = () => {
      if (
        state.status !== "Scan stopped" &&
        !document.hidden &&
        Date.now() - (state.checked ?? 0) > 15000
      )
        void scanMac();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(repeat);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
      resetMacDiscovery();
    };
  }, []);
  return null;
}

function resetMacDiscovery() {
  stopScan();
  ticket++;
  window.clearTimeout(poll);
  clearOperations();
  clearReceipts();
  state = { busy: false, status: `Waiting for ${computerName}`, preference: "" };
}
