import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Activity, Monitor, Minus, Plus, ChevronRight, RadioTower } from "lucide-react";
import {
  AuthDiagnosticsReadScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
} from "@orbit/contracts";
import { threadKey } from "@orbit/client-runtime/state/entities";
import { useHiddenThreadKeys, type useThreadShells } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { type EnvironmentPresentation, usePrimaryEnvironmentId } from "../../state/environments";
import { request, useMacReading } from "../../components/settings/MacResourcePanel";
import { resolveSidebarThreadStatus } from "../../components/Sidebar.logic";
import { TraceSignal } from "../../components/chat/TraceSignal";
import { nativeResourceSample, useResourceTelemetry } from "../../lib/resourceTelemetryState";
import { formatBytes } from "../../lib/formatBytes";
import { openActivity } from "./activity";
import * as DateTime from "effect/DateTime";

type Shell = ReturnType<typeof useThreadShells>[number];
type Usage = {
  threadId: string | null;
  provider: string;
  cpu: number;
  memory: number;
  count: number;
};
type Breakdown = { at: number; agents: Usage[] };

function useBreakdown(id: EnvironmentId | null) {
  const [stats, setStats] = useState<Breakdown>();
  useEffect(() => {
    if (!id) return;
    const ctrl = new AbortController();
    let timer: number;
    async function update() {
      if (!document.hidden) {
        try {
          const data = await request<Breakdown>("agents", undefined, ctrl.signal);
          if (!ctrl.signal.aborted) setStats(data);
        } catch {
          if (!ctrl.signal.aborted) setStats(undefined);
        }
      }
      if (!ctrl.signal.aborted) timer = window.setTimeout(update, 10000);
    }
    void update();
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, [id]);
  return id && stats && Date.now() - stats.at < 60000 ? stats : null;
}

function Machine({
  machine,
  threads,
  selected,
  pick,
}: {
  machine: EnvironmentPresentation;
  threads: readonly Shell[];
  selected: boolean;
  pick: () => void;
}) {
  const id = machine.environmentId;
  const live = machine.connection.phase === "connected";
  const local = usePrimaryEnvironmentId() === id;
  const inspect = useEnvironmentScope(id, AuthDiagnosticsReadScope);
  const settings = useEnvironmentScope(id, AuthSettingsWriteScope);
  const { report, error } = useMacReading(local && live && inspect);
  const stats = useBreakdown(local && live && inspect && settings ? id : null);
  const resource = useResourceTelemetry(selected && live && inspect ? id : null);
  const refresh = useRef(resource.refresh);
  useEffect(() => {
    refresh.current = resource.refresh;
  }, [resource.refresh]);
  useEffect(() => {
    if (!selected || !live || !inspect) return;
    const tick = setInterval(() => {
      if (!document.hidden) refresh.current();
    }, 15000);
    return () => clearInterval(tick);
  }, [selected, live, inspect, id]);
  const sampled = nativeResourceSample(resource.data);
  const totals =
    selected && !resource.error && sampled && Date.now() - DateTime.toEpochMillis(sampled) < 60000
      ? resource.data?.groups.allOrbit
      : null;
  const usage = new Map<string, Usage>();
  for (const row of stats?.agents ?? []) {
    if (!row.threadId) continue;
    const prior = usage.get(row.threadId);
    usage.set(
      row.threadId,
      prior
        ? {
            ...row,
            memory: row.memory + prior.memory,
            cpu: row.cpu + prior.cpu,
            count: row.count + prior.count,
          }
        : row,
    );
  }
  const agents = live
    ? threads
        .flatMap((thread) => {
          const status = resolveSidebarThreadStatus(thread);
          const measured = usage.get(thread.id);
          const active =
            status === "preparing" ||
            status === "working" ||
            (status === "waiting" && thread.runtime?.status === "running");
          const asks = ["input", "approval", "request"].includes(status);
          if (!active && !asks && !measured && status !== "limited") return [];
          return [{ thread, status, active, asks, measured }];
        })
        .sort(
          (a, b) =>
            Number(b.asks) - Number(a.asks) ||
            Number(b.active) - Number(a.active) ||
            (b.measured?.memory ?? 0) - (a.measured?.memory ?? 0),
        )
    : [];
  const mac = local && inspect && live && !error && report && !report.stale ? report : null;
  const groups = new Map<string, typeof agents>();
  for (const row of agents) {
    const provider =
      row.thread.runtime?.providerName ||
      row.measured?.provider ||
      row.thread.modelSelection.instanceId;
    const list = groups.get(provider) ?? [];
    list.push(row);
    groups.set(provider, list);
  }
  const shared = stats?.agents.filter((a) => a.threadId === null) ?? [];
  const label = machine.label;
  return (
    <section className="bt-machine" data-active={selected}>
      <button
        className="bt-host"
        type="button"
        onClick={pick}
        aria-pressed={selected}
        title={selected ? "Show all machines" : "Focus on " + label}
      >
        <Monitor size={17} />
        <strong className="truncate">{label}</strong>
        <span className="ml-auto text-xs">
          {live ? agents.filter((a) => a.active).length + " active" : machine.connection.phase}
        </span>
      </button>
      {mac && (
        <div className="bt-machine-stats">
          {mac.percent !== null && <span>{mac.percent}% CPU</span>}
          {mac.available !== null && <span>{formatBytes(mac.available)} free</span>}
          {mac.level !== "normal" && <strong>{mac.level} pressure</strong>}
        </div>
      )}
      {totals && (
        <div className="bt-machine-stats">
          Orbit · {totals.currentCpuPercent.toFixed(1)}% CPU · {formatBytes(totals.currentRssBytes)}{" "}
          RAM
        </div>
      )}
      {live && agents.length === 0 && (
        <p className="py-4 text-center text-muted-foreground">No active chats reported</p>
      )}
      {!live && (
        <p className="py-4 text-muted-foreground">Activity unavailable while disconnected.</p>
      )}
      {Array.from(groups, ([name, list]) => (
        <div key={name} className="bt-branch">
          <div className="flex items-center gap-2 text-xs font-medium pb-1">
            <RadioTower size={14} />
            {name}
            {list.some((r) => r.measured) && (
              <span className="text-muted-foreground">
                {list.reduce((n, r) => n + (r.measured?.cpu ?? 0), 0).toFixed(1)}% CPU ·{" "}
                {formatBytes(list.reduce((n, r) => n + (r.measured?.memory ?? 0), 0))} RAM measured
              </span>
            )}
          </div>
          {list.map(({ thread, active, asks, status, measured }) => (
            <Link
              key={thread.id}
              className="bt-leaf"
              data-busy={active}
              data-ask={asks}
              to="/$environmentId/$threadId"
              params={{ environmentId: id, threadId: thread.id }}
            >
              <TraceSignal
                pattern={asks ? "ask" : status === "limited" ? "stop" : active ? "busy" : "wait"}
                live={active}
              />
              <div className="min-w-0 flex-1">
                <div className="truncate" title={thread.title}>
                  {thread.title}
                </div>
                <div className="text-xs text-muted-foreground truncate">
                  {asks
                    ? status === "approval"
                      ? "Approval required"
                      : "Input required"
                    : status === "limited"
                      ? "Limit reached"
                      : active
                        ? status === "waiting"
                          ? "Waiting"
                          : "Running"
                        : "Idle"}{" "}
                  · {thread.modelSelection.model}
                  {active && Date.now() - Date.parse(thread.updatedAt) > 120000 && (
                    <span className="text-[var(--bt-accent)]">
                      {" "}
                      · No chat update for{" "}
                      {Math.floor((Date.now() - Date.parse(thread.updatedAt)) / 60000)} min
                    </span>
                  )}
                </div>
                {measured && (
                  <div
                    className="text-xs tabular-nums"
                    title={measured.count + " processes · CPU per core, resident memory"}
                  >
                    {measured.cpu.toFixed(1)}% CPU · {formatBytes(measured.memory)} RAM
                  </div>
                )}
              </div>
              <ChevronRight size={13} />
            </Link>
          ))}
        </div>
      ))}
      {shared.map((r, i) => (
        <p className="text-xs text-muted-foreground py-1" key={i}>
          {r.provider} shared · {r.cpu.toFixed(1)}% CPU · {formatBytes(r.memory)}
        </p>
      ))}
      {mac?.volumes.map((v) => (
        <p key={v.root} className="truncate text-xs text-muted-foreground">
          {v.root} · {v.free == null ? "Free space unavailable" : formatBytes(v.free) + " free"}
          {v.readOnly ? " · Read only" : ""}
        </p>
      ))}
      {mac && mac.holds.length > 0 && <p className="py-2 text-xs">{mac.holds.join(" · ")}</p>}
      {live && inspect && (
        <button
          type="button"
          className="bt-action mt-2"
          onClick={() => openActivity("internal-workers", id)}
        >
          Manage processes <ChevronRight size={12} />
        </button>
      )}
    </section>
  );
}

export function FleetMap({
  machines,
  threads,
  selected,
  pick,
}: {
  machines: readonly EnvironmentPresentation[];
  threads: readonly Shell[];
  selected: string | null;
  pick: (id: EnvironmentId | null) => void;
}) {
  const [zoom, zoomTo] = useState(100);
  const hidden = useHiddenThreadKeys();
  const [filter, search] = useState("");
  const shown = machines.filter((m) => !selected || m.environmentId === selected);
  const query = filter.trim().toLowerCase();
  return (
    <details open className="bt-panel">
      <summary className="cursor-pointer font-medium">
        <Activity size={15} className="inline mr-2 text-[var(--bt-accent)]" />
        Machine map
      </summary>
      <div className="bt-toolbar py-3">
        <input
          type="search"
          className="rounded-md border bg-transparent px-2 py-1 text-xs max-w-full"
          aria-label="Find an active chat or model"
          placeholder="Find a chat or model"
          value={filter}
          onChange={(e) => search(e.target.value)}
        />
        <div className="bt-choice">
          <button
            type="button"
            aria-label="Zoom out"
            disabled={zoom <= 70}
            onClick={() => zoomTo(zoom - 10)}
          >
            <Minus size={13} />
          </button>
          <button type="button" title="Reset zoom" onClick={() => zoomTo(100)}>
            {zoom}%
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            disabled={zoom >= 150}
            onClick={() => zoomTo(zoom + 10)}
          >
            <Plus size={13} />
          </button>
        </div>
      </div>
      <div className="bt-net">
        <div className="bt-grid" style={{ zoom: zoom / 100 }}>
          <button type="button" className="bt-hub" onClick={() => pick(null)}>
            {selected ? "All machines" : "Orbit · " + machines.length + " connected or saved"}
          </button>
          <div className="bt-branches">
            {shown.map((machine) => (
              <Machine
                key={machine.environmentId}
                machine={machine}
                selected={selected === machine.environmentId || machines.length === 1}
                pick={() => pick(selected === machine.environmentId ? null : machine.environmentId)}
                threads={threads.filter(
                  (t) =>
                    t.environmentId === machine.environmentId &&
                    !t.deletedAt &&
                    !t.archivedAt &&
                    !hidden.has(threadKey({ environmentId: t.environmentId, threadId: t.id })) &&
                    (!query ||
                      [t.title, t.modelSelection.model, t.runtime?.providerName]
                        .join(" ")
                        .toLowerCase()
                        .includes(query)),
                )}
              />
            ))}
          </div>
        </div>
      </div>
      <p className="pt-2 text-xs text-muted-foreground">
        Select a machine to focus. Process readings appear only for tracked sessions. CPU is per
        core.
      </p>
    </details>
  );
}
