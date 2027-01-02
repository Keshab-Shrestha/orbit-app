import { useEffect, useSyncExternalStore } from "react";

type Action = "overview" | "prepare" | "preview" | "apply";
export type Report = {
  head: string;
  /** The installed version is made from the current commit. */
  current: boolean;
  /** Files with changes that are not in a commit. A build uses commits only. */
  dirty: number;
  /** A chat, a worker or an automation runs now. */
  busy: boolean;
  installed: string[];
  changes: string[];
  rollback: string | null;
  candidate?: string;
  compatible?: boolean;
  problem?: string;
  state: { phase?: string; note?: string };
};
type Snapshot = { data?: Report | undefined; error: string; waiting: boolean };
type Bridge = {
  invoke: (name: string, options: { action: Action; revision: string }) => Promise<Report | null>;
};

const RUNNING = new Set(["building", "installing", "preview"]);
export const isRunning = (data?: Report) => RUNNING.has(data?.state.phase ?? "");

export type ReleaseStep = "none" | "commit" | "rebuild" | "building" | "restart" | "wait" | "failed";
/** The one thing the owner can do next. */
export function releaseStep(data?: Report): ReleaseStep {
  if (!data) return "none";
  if (isRunning(data)) return "building";
  if (data.candidate && data.compatible) {
    if (data.current) return "none";
    return data.busy ? "wait" : "restart";
  }
  if (data.dirty) return "commit";
  if (data.current) return "none";
  return data.state.phase === "failed" || data.candidate ? "failed" : "rebuild";
}

// The state stays here, so a build in progress still shows when the owner opens Settings again.
let snapshot: Snapshot = { error: "", waiting: false };
const listeners = new Set<() => void>();
function publish(next: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...next };
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

async function invoke(action: Action) {
  const bridge = (window as Window & { __TAURI_INTERNALS__?: Bridge }).__TAURI_INTERNALS__;
  if (!bridge) throw new Error("Open the installed Mac app to manage versions.");
  // No answer means that this Mac has no Orbit source, as with a downloaded app.
  const report = await bridge.invoke("release_center", { action, revision: snapshot.data?.head ?? "" });
  return report ?? undefined;
}

/** A background check. It never blocks a button, and a failure keeps the last known state. */
async function checkRelease() {
  if (snapshot.waiting) return;
  try {
    const data = await invoke("overview");
    if (!snapshot.waiting) publish({ data });
  } catch (cause) {
    // Settings shows why there is no state at all. One missed check later is not a problem.
    if (!snapshot.data && !snapshot.waiting)
      publish({ error: cause instanceof Error ? cause.message : String(cause) });
  }
}

/** An action of the owner. The app asks for approval before each action that changes something. */
export async function runRelease(action: Action = "overview") {
  if (snapshot.waiting) return;
  publish({ waiting: true, error: "" });
  try {
    if (action !== "overview") {
      await invoke(action);
      // The release script writes its first state shortly after it starts.
      await new Promise((resolve) => window.setTimeout(resolve, 1100));
    }
    publish({ data: await invoke("overview") });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    if (message !== "Cancelled.") publish({ error: message });
  } finally {
    publish({ waiting: false });
  }
}

export function useRelease(enabled: boolean) {
  const value = useSyncExternalStore(subscribe, () => snapshot);
  const running = isRunning(value.data);
  useEffect(() => {
    if (!enabled) return;
    const check = () => {
      if (!document.hidden) void checkRelease();
    };
    check();
    const timer = window.setInterval(check, running ? 5000 : 30000);
    window.addEventListener("focus", check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [enabled, running]);
  return value;
}
