import { threadKey } from "@orbit/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@orbit/client-runtime/state/models";
import type { EnvironmentId, OrchestrationV2PendingBackgroundTask } from "@orbit/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { Activity, ArrowUpRight } from "lucide-react";
import { useState } from "react";
import { useHiddenThreadKeys } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { settingsScopeEnvironmentLabel } from "../../components/settings/settingsScopeAxis";
import { Section, StatusDot } from "../ui";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";

export const taskKind = (task: OrchestrationV2PendingBackgroundTask) =>
  ({ command: "Command", monitor: "Monitor", subagent: "Agent", background_task: "Background task" })[task.kind];

export function backgroundRows(
  threads: readonly EnvironmentThreadShell[],
  machines: ReadonlyMap<EnvironmentId, { label: string; connected: boolean }>,
  hidden: ReadonlySet<string>,
) {
  return threads.flatMap(thread => {
    const machine = machines.get(thread.environmentId);
    const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
    if (!machine || hidden.has(key) || thread.archivedAt || thread.deletedAt) return [];
    return (thread.pendingBackgroundTasks ?? []).map(task => ({
      id: JSON.stringify([key, task.sourceThreadId, task.taskId]),
      thread, machine, kind: taskKind(task),
      state: !machine.connected ? "Last known" : task.awaited ? "Waiting" : "Running",
    }));
  });
}

export function BackgroundActivity({ threads, selected, hideEmpty = false, compact = false }: {
  threads: readonly EnvironmentThreadShell[];
  selected?: EnvironmentId | undefined;
  hideEmpty?: boolean;
  compact?: boolean;
}) {
  const { environments, isReady } = useEnvironments();
  const hidden = useHiddenThreadKeys();
  const navigate = useNavigate();
  const [page, setPage] = useState(0);
  const machines = new Map(environments.filter(m => !selected || selected === m.environmentId).map(m =>
    [m.environmentId, { label: settingsScopeEnvironmentLabel(m, environments), connected: m.connection.phase === "connected" }]));
  const rows = backgroundRows(threads, machines, hidden);
  const size = compact ? 3 : 8;
  const last = Math.max(0, Math.ceil(rows.length / size) - 1);
  const start = Math.min(page, last) * size;
  const shown = rows.slice(start, start + size);
  const describe = (row: typeof rows[number], number: number) =>
    [number, row.kind, row.state, row.thread.title, row.machine.label, "Chat updated " + new Date(row.thread.updatedAt).toLocaleString()].join(". ");
  const unknown = [...machines.values()].filter(machine => !machine.connected).length;
  const summary = !isReady ? "Loading background activity." :
    rows.length + " background tasks in visible chats." + (unknown ? " Status unavailable on " + unknown + " machines." : "");
  useVoiceTarget(JSON.stringify([selected, start, ...shown.map(row => [row.id, row.machine.connected])]));
  useVoiceActions([
    { phrases: ["read background activity", "background status", "what is running in the background"], run: () =>
      [summary, ...shown.map((row, i) => describe(row, start + i + 1))].join(" ") },
    ...shown.map((row, i) => ({
      phrases: ["open background task " + (start + i + 1), "show background task " + (start + i + 1)],
      run: async () => {
        if (!row.machine.connected) return "Reconnect " + row.machine.label + " to inspect this task.";
        await navigate({ to: "/$environmentId/$threadId",
          params: { environmentId: row.thread.environmentId, threadId: row.thread.id } });
        return "Opened " + row.thread.title + ". Say show background details.";
      },
    })),
    ...([-1, 1] as const).flatMap(direction => {
      const next = start / size + direction;
      return next < 0 || next > last ? [] : [{
        phrases: [direction > 0 ? "next background page" : "previous background page"],
        run: () => { setPage(next); return "Background page " + (next + 1); },
      }];
    }),
  ]);
  if ((compact || hideEmpty) && !rows.length) return null;
  return <Section title="Background activity" icon={<Activity aria-hidden className="size-4" />}
    action={compact && <Link className="text-sm underline" to="/orbit/fleet">Open Activity</Link>}>
    <div data-liquid-panel="" className="overflow-hidden rounded-(--surface-radius) border bg-card">
      <p role="status" className="px-3 py-2 text-xs text-muted-foreground">{summary}</p>
      <ol start={start + 1} className="divide-y">{shown.map((row, index) => {
        const content = <>
          <span className="tabular-nums text-muted-foreground">{start + index + 1}</span>
          <span className="min-w-0 flex-1"><strong className="block truncate font-medium">{row.thread.title}</strong>
            <span className="block truncate text-xs text-muted-foreground">{row.machine.label} · {row.kind} · Chat updated {new Date(row.thread.updatedAt).toLocaleString()}</span>
          </span>
          <StatusDot tone={!row.machine.connected ? "idle" : row.state === "Waiting" ? "warn" : "live"} label={row.state} />
        </>;
        const style = "flex items-center gap-3 px-3 py-2.5 text-sm";
        return <li key={row.id}>{row.machine.connected ?
          <Link className={style + " hover:bg-muted focus-visible:outline-ring"} to="/$environmentId/$threadId"
            params={{ environmentId: row.thread.environmentId, threadId: row.thread.id }}>{content}<ArrowUpRight aria-hidden className="size-4" /></Link> :
          <div className={style}>{content}</div>}</li>;
      })}</ol>
      {last > 0 && <div className="flex items-center justify-end gap-3 border-t px-3 py-2 text-xs [&_button:disabled]:opacity-40">
        <button type="button" disabled={!start} onClick={() => setPage(start / size - 1)}>Previous background page</button>
        <span>{start / size + 1} / {last + 1}</span>
        <button type="button" disabled={start / size === last} onClick={() => setPage(start / size + 1)}>Next background page</button>
      </div>}
    </div>
  </Section>;
}
