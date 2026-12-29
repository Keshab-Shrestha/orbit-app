import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadShells } from "../../state/threads";
import { useEffect, useRef, useState } from "react";
import type { EnvironmentId } from "@orbit/contracts";
import { macDesktop } from "../../lib/macDefaults";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import type { TeamAssignment } from "./teamActivity";

type Listener = { busy: boolean; refresh: () => void };
const watches = new Map<EnvironmentId, { listeners: Set<Listener>; stop: () => void }>();
function subscribe(id: EnvironmentId, listener: Listener) {
  let watch = watches.get(id);
  if (!watch) {
    const listeners = new Set<Listener>();
    let last = Date.now();
    function check(force: boolean) {
      if (document.hidden || !navigator.onLine) return;
      const now = Date.now();
      const period = force ? 1000 : [...listeners].some((l) => l.busy) ? 10000 : 60000;
      if (now >= last && now - last < period) return;
      last = now;
      listeners.values().next().value?.refresh();
    }
    const resume = () => check(true);
    let queued = 0;
    let outcomes = 0;
    const shellAtom = environmentThreadShells.quietThreadShellsAtom;
    function signature() {
      return JSON.stringify(appAtomRegistry.get(shellAtom)
        .filter(shell => shell.environmentId === id)
        .map(shell => [shell.id, shell.source.latestRunId, shell.source.status,
          shell.hasPendingApprovals, shell.hasPendingUserInput]));
    }
    let previous = signature();
    const unsubscribe = appAtomRegistry.subscribe(shellAtom, () => {
      if (queued || document.hidden) return;
      queued = window.setTimeout(() => {
        queued = 0;
        const next = signature();
        if (previous !== next) {
          previous = next;
          check(true);
          // The desktop scheduler checks terminal runs every five seconds.
          if (!outcomes) outcomes = window.setTimeout(() => { outcomes = 0; resume(); }, 6500);
        }
      }, 650);
    });
    const tick = window.setInterval(() => check(false), 5000);
    const events = ["pageshow", "online", "focus"];
    for (const e of events) window.addEventListener(e, resume);
    document.addEventListener("visibilitychange", resume);
    watch = {
      listeners,
      stop() {
        clearInterval(tick);
        unsubscribe();
        window.clearTimeout(queued);
        window.clearTimeout(outcomes);
        for (const e of events) window.removeEventListener(e, resume);
        document.removeEventListener("visibilitychange", resume);
      },
    };
    watches.set(id, watch);
  }
  watch.listeners.add(listener);
  return () => {
    watch.listeners.delete(listener);
    if (!watch.listeners.size) {
      watch.stop();
      watches.delete(id);
    }
  };
}

export function useWorkSync(id: EnvironmentId | null, busy: boolean) {
  const env = macDesktop || busy ? id : null;
  const goals = useEnvironmentQueryRefresh(
    env ? serverEnvironment.goals({ environmentId: env, input: {} }) : null,
  );
  const runs = useEnvironmentQueryRefresh(
    env ? serverEnvironment.taskRuns({ environmentId: env, input: { latestByTaskAndThread: true } }) : null,
  );
  const ref = useRef<Listener>({ busy, refresh: () => {} });
  useEffect(() => {
    const entry = ref.current;
    entry.busy = busy;
    entry.refresh = () => {
      if (!runs.isPending()) runs.refresh();
      if (!goals.isPending()) goals.refresh();
    };
  });
  useEffect(() => (env ? subscribe(env, ref.current) : undefined), [env]);
}

export function WorkSyncStatus({
  environmentId,
  rows,
}: {
  environmentId: EnvironmentId;
  rows: readonly TeamAssignment[];
}) {
  const goals = useEnvironmentQuery(serverEnvironment.goals({ environmentId, input: {} }));
  const runs = useEnvironmentQuery(serverEnvironment.taskRuns({ environmentId, input: { latestByTaskAndThread: true } }));
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => {
      if (!document.hidden) setNow(Date.now());
    };
    const timer = setInterval(tick, 10000);
    window.addEventListener("online", tick);
    window.addEventListener("offline", tick);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", tick);
      window.removeEventListener("offline", tick);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  const last = Math.min(goals.dataUpdatedAt, runs.dataUpdatedAt);
  const pending = goals.isPending || runs.isPending;
  const active = rows.filter((r) => r.active);
  const quiet = active.filter((r) => now - Date.parse(r.updatedAt ?? r.startedAt ?? "") > 600000);
  const state = !navigator.onLine
    ? "Offline"
    : goals.error || runs.error
      ? "Sync failed"
      : !last
        ? "Connecting"
        : now - last > (active.length ? 30000 : 90000)
          ? "Updates delayed"
          : active.length
            ? "Active"
            : "Synced";
  return (
    <div className="bt-toolbar border-b px-3 py-1 text-xs text-muted-foreground">
      <span>
        {state}
        {last ? " · Last sync " + new Date(last).toLocaleTimeString() : ""}
      </span>
      {!!quiet.length && (
        <span className="text-[var(--bt-accent)]" title={quiet.map((r) => r.name).join(", ")}>
          {quiet.length} possibly stalled · no update for 10 min
        </span>
      )}
      <button
        type="button"
        className="ml-auto underline"
        disabled={pending}
        onClick={() => {
          goals.refresh();
          runs.refresh();
        }}
      >
        Refresh
      </button>
    </div>
  );
}
