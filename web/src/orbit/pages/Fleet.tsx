import {LiveAssignments} from "../overview/LiveAssignments";
import {FleetMap} from "../overview/FleetMap";
import { MacResourcePanel } from "../../components/settings/MacResourcePanel";
import {PluginTimeline} from "../knowledge/PluginTimeline";
import { PluginActivity } from "../knowledge/PluginActivity";
import { SharedActivity } from "../overview/SharedActivity";
import { ReportSlot } from "../overview/TaskWidget";
import { RequestActivity } from "../overview/RequestActivity";
import { CommandInspector } from "../voice/CommandInspector";
import { openActivity } from "../overview/activity";
import { useEffect, useRef, useState } from "react";
import { WorkBeam } from "../../motion/OrbitMotion";
import { macDesktop } from "../../lib/macDefaults";
import { useWorkerSnapshot } from "../overview/useWorkerSnapshot";
import { InternalWorkers, needsAttention } from "../overview/InternalWorkers";
import { BackgroundActivity } from "../overview/BackgroundActivity";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { connectionStatusTitle } from "@orbit/client-runtime/connection";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { AuthDiagnosticsReadScope } from "@orbit/contracts";
import type { EnvironmentId } from "@orbit/contracts";
import * as DateTime from "effect/DateTime";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight, ArrowUpRight, Cpu, Laptop, Monitor, Network, Server } from "lucide-react";

import { settingsScopeEnvironmentLabel } from "../../components/settings/settingsScopeAxis";
import { resolveSidebarThreadStatus } from "../../components/Sidebar.logic";
import { Button } from "../../components/ui/button";
import { formatBytes } from "../../lib/formatBytes";
import { nativeResourceSample, useResourceTelemetry } from "../../lib/resourceTelemetryState";
import { cn } from "../../lib/utils";
import { threadKey } from "@orbit/client-runtime/state/entities";
import { useHiddenThreadKeys, useProjects, useThreadShells } from "../../state/entities";
import {
  type EnvironmentPresentation,
  useEnvironmentMachines,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";

import { Card, StatusDot } from "../ui";
import { RunHistoryList } from "./RunHistory";
import "./fleet.css";

function ConnectionStatus({ environment }: { readonly environment: EnvironmentPresentation }) {
  const { connection } = environment;
  const tone =
    connection.phase === "connected"
      ? "success"
      : connection.phase === "error" || connection.phase === "unsupported"
        ? "danger"
        : connection.phase === "connecting" || connection.phase === "reconnecting"
          ? "warn"
          : "idle";
  return <StatusDot tone={tone} label={connectionStatusTitle(connection)} />;
}

export function Resources({
  environment,
}: {
  readonly environment: EnvironmentPresentation | undefined;
}) {
  const navigate = useNavigate();
  const id = environment?.connection.phase === "connected" ? environment.environmentId : null;
  const { data, error, isPending, refresh: refreshNative } = useResourceTelemetry(id);
  const sampled = nativeResourceSample(data);
  const health = data?.health.native.status;
  const permitted = useEnvironmentScope(id, AuthDiagnosticsReadScope);
  const host = useEnvironmentQuery(
    id && permitted && sampled === null
      ? serverEnvironment.hostResources({ environmentId: id, input: {} })
      : null,
  );
  const fallback = sampled === null && id && permitted && !host.error ? host.data : null;
  const totals = sampled !== null ? data?.groups.allOrbit : undefined;
  function refresh() {
    refreshNative();
    if (sampled === null && permitted) host.refresh();
  }
  const scope = fallback
    ? "Whole machine · " + new Date(fallback.sampledAt).toLocaleTimeString()
    : "";
  const hostCpu =
    fallback?.cpuUtilization == null
      ? "Unavailable"
      : (fallback.cpuUtilization * 100).toFixed(1) + "%";
  useVoiceActions([
    {
      phrases: ["open diagnostics", "show machine processes", "open process monitor"],
      run: async () => {
        if (!id) return "Select a connected machine first.";
        await navigate({
          to: "/settings/maintenance",
          search: { tab: "diagnostics", machine: id },
        });
        return "Diagnostics for " + environment?.label + ". Say read server children.";
      },
    },
    {
      phrases: ["read resources", "read machine resources"],
      run: () =>
        totals
          ? environment?.label +
            ". Orbit CPU " +
            totals.currentCpuPercent.toFixed(1) +
            " percent. Memory " +
            formatBytes(totals.currentRssBytes) +
            ". " +
            totals.processCount +
            " processes."
          : fallback
            ? environment?.label +
              ". " +
              scope +
              ". CPU " +
              hostCpu +
              ". Available memory " +
              formatBytes(fallback.availableMemoryBytes) +
              ". Orbit process breakdown unavailable."
            : isPending
              ? "Loading resources."
              : "Resource telemetry unavailable.",
    },
    ...(id && (data || error)
      ? [
          {
            phrases: ["refresh resources"],
            run: () => {
              refresh();
              return "Refresh requested.";
            },
          },
        ]
      : []),
  ]);

  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-[length:var(--orbit-text-reading)] leading-snug font-semibold">
          <Cpu aria-hidden className="size-4 text-muted-foreground" />
          {fallback ? "Machine resources" : "Orbit resources"}
        </h3>
        {id && (data || error) && (
          <Button size="xs" variant="outline" onClick={refresh}>
            Refresh
          </Button>
        )}
      </div>
      {environment && (
        <p className="-mt-2 text-[length:var(--orbit-text-caption)] text-muted-foreground [overflow-wrap:anywhere]">
          {environment.label}
        </p>
      )}
      {environment && (
        <Link
          to="/settings/maintenance"
          search={{ tab: "diagnostics", machine: environment.environmentId }}
          className="w-fit text-[length:var(--orbit-text-caption)] underline underline-offset-4"
        >
          Open diagnostics
        </Link>
      )}
      {fallback && (
        <p className="text-xs text-muted-foreground">
          {scope} · Orbit process breakdown unavailable
        </p>
      )}
      {sampled !== null && totals && (
        <p className="text-[length:var(--orbit-text-caption)] text-muted-foreground">
          {health === "degraded" ? "Degraded · " : ""}Sampled{" "}
          {new Date(DateTime.toEpochMillis(sampled)).toLocaleTimeString()}
        </p>
      )}
      {totals || fallback ? (
        <dl className="grid grid-cols-3 gap-1.5">
          {(fallback
            ? [
                { label: "Host CPU", value: hostCpu },
                { label: "Available", value: formatBytes(fallback.availableMemoryBytes) },
                { label: "Total RAM", value: formatBytes(fallback.totalMemoryBytes) },
              ]
            : totals
              ? [
                  { label: "CPU", value: `${totals.currentCpuPercent.toFixed(1)}%` },
                  { label: "Memory", value: formatBytes(totals.currentRssBytes) },
                  { label: "Processes", value: totals.processCount },
                ]
              : []
          ).map(({ label, value }) => (
            <div
              key={label}
              className="min-w-0 rounded-lg bg-foreground/2 px-2.5 py-2 tabular-nums"
            >
              <dt className="text-[length:var(--orbit-text-caption)] text-muted-foreground">
                {label}
              </dt>
              <dd className="text-[length:var(--orbit-text-metric)] leading-tight font-semibold tabular-nums [overflow-wrap:anywhere]">
                {value}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-[length:var(--orbit-text-body)] leading-snug text-muted-foreground">
          {error
            ? "Resource telemetry could not load."
            : isPending && data === null
              ? "Reading resource telemetry…"
              : "Resource telemetry unavailable."}
        </p>
      )}
    </Card>
  );
}

export function FleetPage({
  selectedId,
  setSelectedId,
  section,
}: {
  section: string;
  selectedId: string | null;
  setSelectedId: (id: EnvironmentId | null) => void;
}) {
  const catalog = useEnvironments();
  const { isReady } = catalog;
  const environments = catalog.environments.map((environment) => ({
    ...environment,
    label: settingsScopeEnvironmentLabel(environment, catalog.environments),
  }));
  const machines = useEnvironmentMachines();
  const primary = usePrimaryEnvironmentId();
  const threads = useThreadShells();
  const hidden = useHiddenThreadKeys();
  const projects = useProjects();
  const selected = environments.find(({ environmentId }) => environmentId === selectedId);
  const visibleEnvironments = selectedId
    ? environments.filter((m) => m.environmentId === selectedId)
    : environments;
  const pluginId = macDesktop ? /^plugin-activity:([a-zA-Z0-9_-]{1,128})$/.exec(section)?.[1] : null;
  const pluginActivity =
    section === "provider-controls" ? ("providers" as const) : section === "plugin-activity" || !!pluginId;
  const view =
    section === "history"
      ? "history"
      : pluginActivity ||
          section === "internal-workers" ||
          section === "processes" ||
          section.startsWith("task:")
        ? "workers"
        : "live";
  const [waitingOpen, setWaitingOpen] = useState(section === "waiting-chats");
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const scroll = body.current?.closest("[data-activity-scroll]");
    scroll?.scrollTo({top:0});
    if (view === "workers") {
      const heading = body.current?.querySelector<HTMLElement>("[data-system-processes]");
      heading?.focus({preventScroll:true});
      heading?.scrollIntoView({block:"start"});
    } else if (view === "history") {
      body.current?.querySelector<HTMLElement>("[data-activity-history]")?.focus({preventScroll:true});
    }
    setWaitingOpen(section === "waiting-chats");
  }, [section, selectedId,view]);
  const resourceEnvironment = selectedId
    ? selected
    : (environments.find(({ environmentId }) => environmentId === primary) ?? environments[0]);

  const liveMachine = resourceEnvironment?.connection.phase === "connected" ? resourceEnvironment.environmentId : null;
  const canInspectPlugin = useEnvironmentScope(pluginId && liveMachine === primary ? liveMachine : null, AuthDiagnosticsReadScope);
  const snapshot = useWorkerSnapshot(macDesktop && view==="live" ? liveMachine : null);
  const currentWorkers = snapshot.rows?.filter(row=>row.running || !row.id.startsWith("previous-plugin-"));
  const issues = currentWorkers?.filter(row=>!row.paused && needsAttention(row)).length ?? 0;
  const paused = currentWorkers?.filter(row=>row.paused).length ?? 0;
  const workerSummary = !liveMachine || snapshot.failed || !currentWorkers
    ? "Worker status unavailable"
    : issues+" need attention · "+paused+" paused";
  const statusText = [resourceEnvironment?.label,workerSummary,snapshot.lastContact && "Updated "+new Date(snapshot.lastContact).toLocaleTimeString()].filter(Boolean).join(" · ");
  useVoiceActions(macDesktop && view==="live" ? [{phrases:["read worker health","read process health"],run:()=>statusText}] : []);
  const knownIds = new Set(
    environments
      .filter(({ connection }) => connection.phase === "connected")
      .map(({ environmentId }) => environmentId),
  );
  const activity = threads
    .flatMap((thread) => {
      if (
        hidden.has(threadKey({ environmentId: thread.environmentId, threadId: thread.id })) ||
        thread.archivedAt ||
        thread.deletedAt ||
        !knownIds.has(thread.environmentId)
      )
        return [];
      const status = resolveSidebarThreadStatus(thread);
      if (status === "ready") return [];
      const state =
        status === "failed"
          ? ({ label: "Failed", tone: "danger" } as const)
          : status === "limited" && macDesktop
            ? ({label:"Usage limit",tone:"idle"} as const)
            : status === "approval" ||
              status === "input" ||
              status === "request" ||
              status === "limited"
            ? ({ label: "Needs you", tone: "warn" } as const)
            : status === "waiting"
              ? ({ label: "Waiting", tone: "idle" } as const)
              : ({ label: status === "preparing" ? "Starting" : "Running", tone: "live" } as const);
      return [{ thread, state, status }];
    })
    .sort(
      (a, b) =>
        Number(b.status === "approval") - Number(a.status === "approval") ||
        Number(b.state.tone === "warn") - Number(a.state.tone === "warn"),
    );
  const scopedActivity = selectedId
    ? activity.filter(({ thread }) => thread.environmentId === selectedId)
    : activity;
  // Keep aggregate transitions only while Activity is mounted. Never retain thread data.
  const history = useRef(
    new Map<
      EnvironmentId,
      Array<{
        at: string;
        connection: string;
        counts: Record<string, number> | null;
      }>
    >(),
  );
  useEffect(() => {
    if (!isReady) return;
    for (const id of history.current.keys()) {
      if (!environments.some((machine) => machine.environmentId === id)) history.current.delete(id);
    }
    for (const machine of environments) {
      const id = machine.environmentId;
      const rows = activity.filter((row) => row.thread.environmentId === id);
      const connection = machine.connection.phase;
      const counts =
        connection === "connected"
          ? Object.fromEntries(
              ["live", "warn", "danger", "idle"].map((key) => [
                key,
                rows.filter((row) => row.state.tone === key).length,
              ]),
            )
          : null;
      const records = history.current.get(id) ?? [];
      const last = records.at(-1);
      if (last?.connection === connection && JSON.stringify(last.counts) === JSON.stringify(counts))
        continue;
      records.push({ at: new Date().toISOString(), connection, counts });
      history.current.set(id, records.slice(-100));
    }
  }, [activity, environments, isReady]);

  function exportStatus() {
    if (!isReady || !visibleEnvironments.length) return "No machines available to export.";
    const machines = visibleEnvironments.map((machine) => ({
      machine: environments.indexOf(machine) + 1,
      observations: history.current.get(machine.environmentId) ?? [],
    }));
    const link = document.createElement("a");
    const report = { at: new Date().toISOString(), scope: "Activity view session", machines };
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }),
    );
    link.download = "orbit-fleet.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    return "Requested a local timeline of connection states and counts from this Activity panel.";
  }
  const connected = visibleEnvironments.filter(
    ({ connection }) => connection.phase === "connected",
  ).length;

  const groups = [
    { tone: "warn", title: "Needs you" },
    { tone: "live", title: "Running" },
    { tone: "danger", title: "Failed" },
    { tone: "idle", title: "Waiting" },
  ].map((group) => ({
    ...group,
    rows: scopedActivity.filter((row) => row.state.tone === group.tone),
  }));
  const hasWaiting = groups.some(group => group.tone === "idle" && group.rows.length > 0);
  useEffect(() => {
    if (!waitingOpen || view === "history" || !isReady) return;
    const target = body.current?.querySelector<HTMLElement>("#waiting-chats");
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:"nearest"});
  }, [waitingOpen, view, isReady, hasWaiting]);
  const summary = groups.map((group) => group.title + ", " + group.rows.length).join(". ");
  useVoiceTarget(
    JSON.stringify([
      section,
      selectedId,
      environments.map((m) => [m.environmentId, m.connection.phase]),
    ]),
  );
  useVoiceActions([
    {
      phrases: ["read live activity", "read activity summary"],
      run: () =>
        !isReady
          ? "Loading activity."
          : connected
            ? summary +
              (connected < visibleEnvironments.length ? ". Some machines are offline." : "")
            : "No connected machine.",
    },
    ...(view !== "history"
      ? [
          {
            phrases: ["show waiting chats"],
            run: () => {
              if (!isReady || !connected) return "Waiting chats are unavailable until a machine connects.";
              setWaitingOpen(true);
              return (
                scopedActivity.filter((row) => row.state.tone === "idle").length + " waiting chats."
              );
            },
          },
          {
            phrases: ["hide waiting chats"],
            run: () => {
              setWaitingOpen(false);
              return "Waiting chats collapsed.";
            },
          },
        ]
      : []),
    {
      phrases: [
        "export activity summary",
        "export activity timeline",
        "export fleet summary",
        "export fleet timeline",
      ],
      run: exportStatus,
    },
    {
      phrases: ["fleet status", "read machine status", "what changed"],
      run: () =>
        !isReady
          ? "Loading machines."
          : connected +
            " connected. " +
            scopedActivity.length +
            " tracked chats. " +
            visibleEnvironments
              .map((machine) => machine.label + ". " + machine.connection.phase)
              .join(". "),
    },
    {
      phrases: ["show all machines"],
      run: () => {
        setSelectedId(null);
        return "All machines";
      },
    },
    ...environments.map((machine, index) => ({
      phrases: ["show machine " + machine.label, "show machine number " + (index + 1)],
      run: () => {
        setSelectedId(machine.environmentId);
        return machine.label + ". " + machine.connection.phase;
      },
    })),
  ]);
  return (
    <div ref={body} className="flex flex-col gap-4">
      <div
        role="group"
        aria-label="Activity view"
        className="grid grid-cols-2 rounded-xl bg-foreground/5 p-1"
      >
        {(
          [
            ["live", "Live", ""],

            ["history", "History", "history"],
          ] as const
        ).map(([id, title, target]) => (
          <button
            type="button"
            key={id}
            data-activity-history={id === "history" ? "" : undefined}
            aria-pressed={(view==="workers"?"live":view)===id}
            onClick={() => {
              if (view !== id) openActivity(target, selectedId);
            }}
            className={cn(
              "rounded-lg px-1 py-1.5 text-xs font-medium transition-colors focus-visible:outline-ring",
              (view==="workers"?"live":view) === id
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {title}
          </button>
        ))}
      </div>
      {(environments.length > 1 || (selectedId && !selected)) && (
        <select
          aria-label="Activity machine"
          className="min-w-0 flex-1 rounded-lg border bg-background px-2 py-1.5 text-xs"
          value={selectedId ?? ""}
          onChange={(e) =>
            setSelectedId(
              environments.find((m) => m.environmentId === e.target.value)?.environmentId ?? null,
            )
          }
        >
          <option value="">
            {view !== "workers"
              ? "All machines"
              : "Default · " + (resourceEnvironment?.label ?? "Unavailable")}
          </option>
          {selectedId && !selected && <option value={selectedId}>Unavailable machine</option>}
          {environments.map((m) => (
            <option key={m.environmentId} value={m.environmentId}>
              {m.label}
            </option>
          ))}
        </select>
      )}
      {macDesktop && view==="live" && <button type="button" className="flex items-center justify-between gap-3 rounded-(--surface-radius) border bg-card px-3 py-2 text-left text-xs" onClick={()=>openActivity("internal-workers",selectedId)}>
        <span className={issues || snapshot.failed ? "text-[var(--orbit-warn)]" : "text-muted-foreground"}>{statusText}</span>
        <span>Processes ↗</span>
      </button>}
      {view==="live" && (macDesktop && resourceEnvironment && resourceEnvironment.environmentId===primary ? <>
        <MacResourcePanel id={liveMachine}/>
        <details className="rounded-(--surface-radius) border bg-card px-3 py-2 text-xs">
          <summary className="cursor-pointer text-muted-foreground">Orbit CPU, memory and processes</summary>
          <div className="pt-2"><Resources environment={resourceEnvironment}/></div>
        </details>
      </> : <Resources environment={resourceEnvironment}/>)}
      {macDesktop&&view==="live"&&isReady&&resourceEnvironment&&liveMachine&&<LiveAssignments key={liveMachine} environment={liveMachine} primary={liveMachine===primary} label={resourceEnvironment.label}/>}
      {macDesktop&&view==="live"&&isReady&&environments.length>0&&<FleetMap machines={environments} threads={threads} selected={selectedId} pick={setSelectedId}/>}
      {!isReady ? (
        <p role="status">Loading activity…</p>
      ) : !connected ? (
        <p role="status" className="text-xs text-muted-foreground">
          No connected machine. Work may still be running.
        </p>
      ) : (
        connected < visibleEnvironments.length && (
          <p className="text-xs text-muted-foreground">Showing connected machines only.</p>
        )
      )}
      {view !== "history" && (
        <>
          {isReady && connected > 0 && !scopedActivity.some((row) => row.state.tone !== "idle") && (
            <p className="py-2 text-sm text-muted-foreground">
              No chats running or needing attention.
            </p>
          )}
          {groups.map(({ tone, title, rows }) => {
            if (!rows.length) {
              return tone === "idle" && waitingOpen && isReady && connected > 0
                ? <p key={tone} id="waiting-chats" tabIndex={-1} role="status" className="text-sm">No waiting chats on connected machines.</p>
                : null;
            }
            const waiting = tone === "idle";
            return (
              <section key={tone} aria-label={title}>
                {waiting ? (
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 py-2 text-xs font-medium text-muted-foreground"
                    id="waiting-chats"
                    aria-expanded={waitingOpen}
                    onClick={() => setWaitingOpen(!waitingOpen)}
                  >
                    <ChevronRight
                      aria-hidden
                      className={cn("size-3.5", waitingOpen && "rotate-90")}
                    />{" "}
                    Waiting chats · {rows.length}
                  </button>
                ) : (
                  <h3 className="mb-1 text-xs font-semibold">
                    {title} · {rows.length}
                  </h3>
                )}
                {(!waiting || waitingOpen) && (
                  <ul className="divide-y divide-border/60">
                    {rows.map(({ thread, state, status }) => {
                      const project = projects.find(
                        (p) =>
                          p.environmentId === thread.environmentId && p.id === thread.projectId,
                      );
                      const machine =
                        visibleEnvironments.length > 1
                          ? environments.find((m) => m.environmentId === thread.environmentId)
                              ?.label
                          : null;
                      return (
                        <li key={JSON.stringify([thread.environmentId, thread.id])}>
                          <Link
                            to="/$environmentId/$threadId"
                            params={{ environmentId: thread.environmentId, threadId: thread.id }}
                            className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-foreground/5 focus-visible:outline-ring"
                          >
                            {tone === "live" ? (
                              <WorkBeam>
                                <StatusDot tone={tone} label={state.label} />
                              </WorkBeam>
                            ) : tone === "warn" ? (
                              <StatusDot
                                tone={tone}
                                label={
                                  status === "approval"
                                    ? "Approval"
                                    : status === "limited"
                                      ? "Limit"
                                      : "Input"
                                }
                              />
                            ) : null}
                            <span className="min-w-0 flex-1">
                              <span
                                className="block truncate text-sm font-medium"
                                title={thread.title}
                              >
                                {thread.title}
                              </span>
                              <span className="block truncate text-xs text-muted-foreground">
                                {[project?.title, machine].filter(Boolean).join(" · ")}
                              </span>
                            </span>
                            <ArrowUpRight aria-hidden className="size-3.5 text-muted-foreground" />
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
          <ReportSlot
            slot="Activity"
            machine={
              resourceEnvironment?.connection.phase === "connected"
                ? resourceEnvironment.environmentId
                : null
            }
          />
          {(!selectedId || selected) && (
            <BackgroundActivity hideEmpty threads={threads} selected={selected?.environmentId} />
          )}
        </>
      )}
      {view!=="history" && !(macDesktop && view==="live") && <button data-system-processes type="button" className="flex items-center gap-2 text-sm font-medium border-t py-3" aria-expanded={view==="workers"} onClick={()=>openActivity(view==="workers"?"":"internal-workers",selectedId)}>
        <ChevronRight size={15} className={view==="workers"?"rotate-90":""}/>System processes
      </button>}
      {view === "workers" && (
        <>
          <div id="internal-workers" className="scroll-mt-3">
            <div id="provider-controls" className="scroll-mt-3" />
            <div id="plugin-activity" className="scroll-mt-3" />
            {macDesktop && pluginActivity===true && canInspectPlugin && liveMachine && liveMachine===primary &&
              <PluginTimeline {...(pluginId?{only:pluginId}:{})}/>}
            {pluginId ? (
              canInspectPlugin && liveMachine && liveMachine === primary
                ? <PluginActivity key={pluginId} id={pluginId} />
                : <p role="status">Select the connected Mac with diagnostics access to inspect this server.</p>
            ) : <InternalWorkers
              key={String(pluginActivity)}
              pluginActivity={pluginActivity}
              environmentId={
                resourceEnvironment?.connection.phase === "connected"
                  ? resourceEnvironment.environmentId
                  : null
              }
              machine={resourceEnvironment?.label ?? "No machine"}
            />}
          </div>

          {environments.length > 1 && (
            <details>
              <summary className="cursor-pointer text-xs">Machine graph</summary>
              <Card className="orbit-fleet-map overflow-x-auto">
                <div className="flex w-max min-w-full flex-col items-center">
                  <div className="orbit-fleet-root rounded-(--surface-radius) border border-(--surface-border) bg-card px-4 py-2.5">
                    <span className="flex items-center gap-2 text-[length:var(--orbit-text-reading)] leading-snug font-semibold">
                      <Network aria-hidden className="size-4 text-(--orbit-live)" />
                      Orbit
                    </span>
                  </div>
                  {environments.length === 0 ? (
                    <p className="mt-4 text-[length:var(--orbit-text-body)] leading-snug text-muted-foreground">
                      {isReady ? "No environments configured." : "Loading environments…"}
                    </p>
                  ) : (
                    <ul
                      aria-label="Machine nodes"
                      className="orbit-fleet-nodes flex w-max justify-center gap-4"
                    >
                      {environments.map((environment) => {
                        const { environmentId, label, connection } = environment;
                        const machine = machines.get(environmentId);
                        const Icon =
                          machine === "laptop"
                            ? Laptop
                            : machine === "server" || machine === "cloud"
                              ? Server
                              : Monitor;
                        return (
                          <li
                            key={environmentId}
                            className="orbit-fleet-node flex w-44 shrink-0 justify-center"
                            data-connected={connection.phase === "connected"}
                          >
                            <button
                              type="button"
                              aria-pressed={selected?.environmentId === environmentId}
                              onClick={() =>
                                setSelectedId(
                                  selected?.environmentId === environmentId ? null : environmentId,
                                )
                              }
                              className="flex w-full min-w-0 items-center gap-2 rounded-(--surface-radius) border border-(--surface-border) bg-card p-2.5 text-left outline-none hover:border-ring/60 focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-ring aria-pressed:bg-accent"
                            >
                              <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                              <span className="flex min-w-0 flex-col">
                                <span className="text-[length:var(--orbit-text-reading)] leading-snug font-medium [overflow-wrap:anywhere]">
                                  {label}
                                </span>
                                <ConnectionStatus environment={environment} />
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </Card>
            </details>
          )}
        </>
      )}
      {view === "history" && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {!macDesktop && <Link
              className="text-xs font-medium underline underline-offset-4"
              to="/orbit/work"
              search={{ tab: "runs", ...(selected ? { machine: selected.environmentId } : {}) }}
            >
              Run history
            </Link>}
            <Button
              className="ml-auto"
              size="sm"
              variant="ghost"
              disabled={!isReady || !visibleEnvironments.length}
              onClick={exportStatus}
              title="Up to 100 changes per machine since opening Activity. Connection states and counts only."
            >
              Export timeline
            </Button>
          </div>
          {macDesktop && <RunHistoryList machine={selectedId ?? undefined} onMachine={setSelectedId} />}
          {primary &&
            resourceEnvironment?.environmentId === primary &&
            resourceEnvironment.connection.phase === "connected" && (
              <SharedActivity key={primary} machine={primary} />
            )}
          <RequestActivity />
          <details className="rounded-(--surface-radius) border bg-card p-3"><summary className="cursor-pointer text-sm font-medium">Command diagnostics</summary><CommandInspector /></details>
        </>
      )}
    </div>
  );
}
