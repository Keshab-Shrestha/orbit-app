import { Link } from "@tanstack/react-router";
import type { TaskRun } from "@orbit/contracts";
import { useState } from "react";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import type { Agent, Task } from "../api";
import { useVoiceActions } from "../voice/voiceActions";
import { StatusDot } from "../ui";
import { AgentStateChip } from "./AgentStateChip";
import type { AgentLoad } from "./agentLoad";
import { runView } from "./taskRun";

const LIMIT = 50;
function result(run: TaskRun) {
  const status = run.history?.status;
  if (!status) return { label: "Unknown", tone: "idle" as const };
  if (status === "interrupted") return { label: "Interrupted", tone: "warn" as const };
  return runView(status, false);
}

export function AgentWorkload({
  agents,
  tasks,
  loads,
  onOpen,
}: {
  agents: readonly Agent[];
  tasks: readonly Task[];
  loads: ReadonlyMap<string, AgentLoad>;
  onOpen: (id: string) => void;
}) {
  const environmentId = usePrimaryEnvironmentId();
  const history = useEnvironmentQuery(
    environmentId
      ? serverEnvironment.taskRuns({
          environmentId,
          input: { history: { limit: LIMIT } },
        })
      : null,
  );
  const [expanded, setExpanded] = useState<string | null>(null);
  const runs = history.data?.runs ?? [];
  const rows = agents
    .map((agent) => {
      const load = loads.get(agent.id);
      const assigned = tasks.filter((t) => t.agentId === agent.id);
      const waiting = assigned.filter(
        (t) => t.state === "needs-you" || t.state === "failed" || t.state === "held",
      );
      const recent = runs.filter((run) => run.agentId === agent.id);
      const current =
        assigned.find((t) => t.state === "running") ??
        waiting[0] ??
        assigned.find((t) => t.state === "queued");
      return { agent, load, waiting, recent, current, queued: assigned.filter(t => t.state === "queued") };
    })
    .sort(
      (a, b) =>
        b.waiting.length - a.waiting.length ||
        (b.load?.active ?? 0) - (a.load?.active ?? 0) ||
        Number(!!b.current) - Number(!!a.current) ||
        b.recent.length - a.recent.length ||
        a.agent.name.localeCompare(b.agent.name),
    );
  const others = rows.filter((r) => !r.current && !r.load?.active && !r.recent.length);
  const active = rows.filter((r) => r.current || r.load?.active || r.recent.length);
  const peak = Math.max(1,...rows.map(row=>row.recent.length));
  const totals = [
    ["Active runs", rows.reduce((sum, row) => sum + (row.load?.active ?? 0), 0)],
    ["Tasks to review", rows.reduce((sum, row) => sum + row.waiting.length, 0)],
    ["Queued tasks", tasks.filter((t) => t.state === "queued" && t.agentId).length],
  ] as const;
  useVoiceActions([
    {
      phrases: ["read workload"],
      run: () => totals.map(([label, n]) => n + " " + label).join(". "),
    },
    ...active.map(({ agent, recent }) => ({
      phrases: ["show runs for " + agent.name],
      run: () => {
        setExpanded(agent.id);
        return (
          recent
            .slice(0, 5)
            .map((run) => (run.history?.title ?? "Agent task") + ". " + result(run).label)
            .join(". ") || "No recent runs."
        );
      },
    })),
  ]);
  return (
    <section data-workload="" aria-label="Agent workload" className="space-y-4 text-xs">
      <div className="grid grid-cols-3 divide-x rounded-(--surface-radius) border bg-card py-4">
        {totals.map(([label, count]) => (
          <div key={label} className="px-4">
            <div className="text-muted-foreground">{label}</div>
            <strong className="text-2xl font-semibold tabular-nums">{count}</strong>
          </div>
        ))}
      </div>
      <header className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">Current work &amp; recent runs</h2>
        <Link className="underline underline-offset-4" to="/orbit/work" search={{ tab: "runs" }}>
          Run history
        </Link>
      </header>
      <p className="text-muted-foreground" role="status">
        {!environmentId || history.error
          ? "Run history unavailable."
          : !history.data
            ? "Loading history…"
            : runs.length
              ? "Latest " + runs.length + " runs · Primary machine · Expand a bar for outcomes"
              : "No recorded task runs yet."}
      </p>
      {!!active.length && (
        <ul className="divide-y overflow-hidden rounded-(--surface-radius) border bg-card">
          {active.map(({ agent, load, recent, current, waiting, queued }) => (
            <li key={agent.id}>
              <div className="flex items-center gap-4 p-3">
                <button
                  className="min-w-0 flex-1 text-left hover:underline"
                  onClick={() => onOpen(agent.id)}
                >
                  <span className="block truncate text-sm font-semibold">{agent.name}</span>
                  <span className="block truncate text-muted-foreground">
                    {current?.state==="running" ? "Running · " : waiting.length
                      ? waiting.length + " to review · "
                      : current
                        ? "Queued · "
                        : recent[0]
                          ? result(recent[0]).label + " · "
                          : ""}
                    {current?.title ?? recent[0]?.history?.title ?? "Agent task"}
                  </span>
                </button>
                <div className="text-right">
                  <AgentStateChip status={agent.status} load={load} />
                  {!!(queued.length || waiting.length) && <button type="button" className="mt-1 block underline underline-offset-2" aria-expanded={expanded === agent.id} onClick={() => setExpanded(expanded === agent.id ? null : agent.id)}>
                    {queued.length} queued · {waiting.length} waiting
                  </button>}
                </div>
                {recent.length ? (
                  <button
                    className="w-44 rounded-md px-2 py-1.5 text-right tabular-nums hover:bg-muted"
                    aria-expanded={expanded === agent.id}
                    aria-label={agent.name + ", " + recent.length + " recent runs"}
                    onClick={() => setExpanded(expanded === agent.id ? null : agent.id)}
                  >
                    {recent.length} {recent.length === 1 ? "run" : "runs"}{" "}
                    {expanded === agent.id ? "▴" : "▾"}
                    <span aria-hidden className="mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-muted">
                      {recent.map(run=><span key={run.id} title={result(run).label}
                        style={{width:100/peak+"%", backgroundColor:run.history?.status==="completed"?"var(--mac-accent)":result(run).tone==="idle"?"var(--orbit-fg-3)":"var(--orbit-"+result(run).tone+")"}}/>)}
                    </span>
                  </button>
                ) : (
                  <span className="w-28 text-center text-muted-foreground">—</span>
                )}
              </div>
              {expanded === agent.id && [...waiting, ...queued].map(t => (
                <Link key={t.id} to="/orbit/work" search={{tab:"inbox"}} hash={t.id} className="flex items-center justify-between gap-3 border-t px-4 py-2 hover:bg-muted">
                  <span className="break-words">{t.title}</span><span>{t.state === "needs-you" ? "Review" : t.state}</span>
                </Link>
              ))}
              {expanded === agent.id &&
                recent.map((run) => (
                  <div
                    key={run.id}
                    className="flex items-center gap-3 border-t bg-muted/30 px-4 py-2"
                  >
                    <time className="text-muted-foreground">
                      {new Date(run.startedAt).toLocaleString(undefined, {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                    <span className="min-w-0 flex-1 truncate">
                      {run.history?.title ?? "Agent task"}
                    </span>
                    <StatusDot {...result(run)} />
                    {environmentId && run.history?.available && (
                      <Link
                        className="underline"
                        to="/$environmentId/$threadId"
                        params={{ environmentId, threadId: run.threadId }}
                        search={{ run: run.id }}
                      >
                        Open run
                      </Link>
                    )}
                  </div>
                ))}
            </li>
          ))}
        </ul>
      )}
      {!!others.length && (
        <div>
          <h3 className="mb-2 font-medium text-muted-foreground">Other agents · {others.length}</h3>
          <div className="flex flex-wrap gap-2">
            {others.map(({ agent, load }) => (
              <button
                key={agent.id}
                onClick={() => onOpen(agent.id)}
                className="flex items-center gap-2 rounded-lg border bg-card/60 px-3 py-2 hover:bg-muted"
              >
                {agent.name} <AgentStateChip status={agent.status} load={load} />
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
