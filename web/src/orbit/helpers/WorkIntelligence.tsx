import { ProviderEvidence } from "./ProviderEvidence";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  grouped,
  independent,
  summarizePerformance,
  type WorkResult,
  type IntelligenceReport,
  type Preference,
} from "@orbit/shared/agentPerformance";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { macDesktop } from "../../lib/macDefaults";
import { Button } from "../../components/ui/button";
import type { Agent, Task } from "../api";
import {
  day,
  time,
  ratio,
  summary,
  modelName,
  modelKey,
  average,
  regressions,
  automation,
  skills,
  teams,
} from "./workInsights";

type Props = {
  view: "learning" | "activity" | "routing";
  agents?: readonly Agent[];
  tasks?: readonly Task[];
};
const muted = "text-muted-foreground";
const part = "grid gap-1.5 border-t pt-2";
const select = "min-w-0 max-w-full rounded-md border bg-background px-2 py-1";
function Fold({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="min-w-0 border-t pt-2">
      <summary className="cursor-pointer font-medium">{title}</summary>
      <div className="mt-2 grid min-w-0 gap-2">{children}</div>
    </details>
  );
}
function Lines({ lines }: { lines: string[] }) {
  return lines.length ? (
    <ul className="grid gap-1">
      {lines.map((line, i) => (
        <li key={i}>{line}</li>
      ))}
    </ul>
  ) : (
    <p className={muted}>Insufficient evidence.</p>
  );
}
function Week({ rows, now }: { rows: WorkResult[]; now: number }) {
  const windows = [0, 1].map((i) =>
    rows.filter((r) => r.ended > now - (i + 1) * 7 * day && r.ended <= now - i * 7 * day),
  );
  const stats = windows.map((w) => summarizePerformance(w));
  const columns = stats.map((s, i) => {
    const group = windows[i]!;
    const retries = group.filter((r) => r.retry);
    return [
      s.total,
      ratio(s.completed, s.scored),
      ratio(s.verified, s.scored),
      ratio(s.first, s.scored),
      ratio(s.accepted, s.scored),
      time(s.durationMs),
      group.filter((r) => r.corrected).length,
      s.assisted,
      ratio(retries.filter((r) => r.accepted).length, retries.length),
      s.provider,
      group.filter((r) => r.limited).length,
    ];
  });
  const labels = [
    "Closed tasks",
    "Completed",
    "Verified",
    "First pass",
    "Accepted",
    "Avg. duration",
    "Corrections",
    "Interventions",
    "Accepted after retry",
    "Provider failures",
    "Limit interruptions",
  ];
  return (
    <div className="grid gap-2">
      <table className="w-full text-left tabular-nums">
        <thead>
          <tr>
            <th className="font-medium">Weekly report</th>
            <th className="text-right font-medium">Last 7d</th>
            <th className="text-right font-medium">Prior 7d</th>
          </tr>
        </thead>
        <tbody>
          {labels.map((label, i) => (
            <tr key={label} className="border-t">
              <th className="py-1 font-normal">{label}</th>
              {columns.map((c, j) => (
                <td className="text-right" key={j}>
                  {c[i]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className={muted}>
        Quality excludes provider failures. First pass means completed without a retry or
        intervention. Verified requires a recorded check. Duration covers the latest assignment on
        completed tasks.
      </p>
    </div>
  );
}
function Breakdown({ rows, title }: { rows: WorkResult[]; title: string }) {
  const stats = summarizePerformance(rows);
  const long = rows.filter((r) => (r.durationMs ?? 0) >= 900000);
  const cost = average(rows, "cost");
  const inputs = rows.reduce((sum, r) => sum + (r.input ?? 0), 0);
  const cached = rows.reduce((sum, r) => sum + (r.cached ?? 0), 0);
  return (
    <div>
      <div className="font-medium">
        {title} · {rows.length} tasks
      </div>
      <p>
        {ratio(stats.verified, stats.scored)} verified · {ratio(stats.first, stats.scored)} first
        pass · {time(stats.durationMs)} average
      </p>
      <p className={muted}>
        {stats.tokens === null
          ? "Tokens unavailable"
          : Math.round(stats.tokens).toLocaleString() +
            " tokens on average (" +
            stats.metered +
            " measured)"}{" "}
        ·{" "}
        {cost === null
          ? "Price unavailable"
          : "~$" +
            cost.toFixed(4) +
            " per task (" +
            rows.filter((r) => r.cost !== null).length +
            " priced)"}
        {inputs ? " · " + Math.round((cached * 100) / inputs) + "% cached input" : ""}
      </p>
      <p className={muted}>
        {stats.provider} provider failures · {rows.filter((r) => r.limited).length} limit
        interruptions
        {long.length
          ? " · ≥15 min completed " +
            ratio(long.filter((r) => r.outcome === "completed").length, long.length)
          : ""}
      </p>
    </div>
  );
}
function Analysis({
  rows,
  data,
  person,
  project,
  tasks,
}: {
  rows: WorkResult[];
  data: IntelligenceReport;
  person: (id: string) => string;
  project: (id: string) => string;
  tasks: readonly Task[];
}) {
  const skill = skills(rows, person, project);
  const teamsList = teams(rows, person);
  const actions = automation(rows, tasks, project);
  const agents = grouped(rows, (r) => JSON.stringify([r.agent, r.category, r.project]));
  const alerts = regressions(rows, data.now);
  return (
    <>
      <Fold title="Task categories and models">
        <p className={muted}>
          Main agent only. Estimates use saved standard rates or your overrides on fully metered
          work. The provider may bill differently.
        </p>
        <Lines
          lines={data.providers.map(
            (p) =>
              p.instance +
              " · " +
              (p.ready ? "Ready" : "Unavailable") +
              (p.version ? " · " + p.version : ""),
          )}
        />
        {grouped(rows, (r) => r.category).map((g) => (
          <Breakdown key={g[0]!.category} rows={g} title={g[0]!.category} />
        ))}
        {grouped(rows, modelKey).map((g) => (
          <Breakdown key={modelKey(g[0]!)} rows={g} title={modelName(g[0]!)} />
        ))}
      </Fold>
      <Fold title={"Regressions and repeated work · " + (alerts.length + actions.length)}>
        <p className={muted}>
          Compares the same project, agent, category, instance and requested model across versions,
          resolved models or weeks. Requires four independent tasks on each side. Changes may
          reflect the workload.
        </p>
        {alerts.length ? <Lines lines={alerts} /> : <p>No supported decline detected.</p>}
        <h4 className="font-medium">Automation candidates</h4>
        <Lines lines={actions} />
      </Fold>
      <Fold title="Agent strengths and workload">
        {agents.map((g) => {
          const r = g[0]!;
          const sample = independent(g.filter((x) => x.eligible));
          const stats = summarizePerformance(sample);
          const issues = stats.repeated.map(([k, n]) => k + " × " + n);
          return (
            <div key={r.task}>
              <div className="font-medium">
                {person(r.agent)} · {project(r.project)} · {r.category}
              </div>
              <p>
                {g.length} assignments ·{" "}
                {sample.length >= 3
                  ? summary(sample) + " verified first pass"
                  : "Insufficient evidence for specialization"}
                {issues.length ? " · " + issues.join(" · ") : ""}
              </p>
            </div>
          );
        })}
        <h4 className="font-medium">Recurring teams</h4>
        <Lines lines={teamsList} />
      </Fold>
      <Fold title="Skills and context">
        <p className={muted}>
          Inclusion means Orbit supplied the instructions. Reported use comes from the agent’s final
          response. Comparisons use similar tasks with the same agent, model and project.
          Associations alone cannot prove a skill caused an outcome.
        </p>
        {skill.reports.length ? (
          skill.reports.map((r, i) => (
            <div key={i}>
              <h4 className="font-medium">{r.label}</h4>
              <p>{r.detail}</p>
            </div>
          ))
        ) : (
          <p>No recorded inclusions.</p>
        )}
        <h4 className="font-medium">Combinations and overlap</h4>
        <Lines lines={skill.combinations} />
      </Fold>
      <Fold title="Project memory">
        <p className={muted}>
          Up to eight enabled projects and 200 recent replies per project over 30 days. Citations
          show which current decisions an answer referenced. Review older or conflicting decisions
          in project memory.
        </p>
        {data.memory?.map((r) => (
          <div key={r.project}>
            <h4 className="font-medium">{project(r.project)}</h4>
            <p>
              {ratio(r.cited, r.supplied)} cited when supplied · {r.unused} repeatedly uncited
            </p>
            <p className={muted}>
              {r.stale} older than 90 days · {r.conflicts} conflicts · {r.superseded} superseded ·{" "}
              {r.merged} duplicates consolidated
            </p>
          </div>
        ))}
        {!data.memory?.length && (
          <p>
            {data.memory ? "No projects with continuity enabled." : "Memory review unavailable."}
          </p>
        )}
      </Fold>
    </>
  );
}
function Report({ view, agents = [], tasks = [] }: Props) {
  const projects = useProjects(),
    env = usePrimaryEnvironmentId();
  const project = (id: string) =>
    projects.find((p) => p.id === id && p.environmentId === env)?.title ?? id;
  const person = (id: string) => agents.find((a) => a.id === id)?.name ?? id;
  const [data, setData] = useState<IntelligenceReport>();
  const [scope, setScope] = useState("");
  const [issue, setIssue] = useState("");
  const [busy, setBusy] = useState(false);
  const current = useRef<AbortController | null>(null);
  const request = async (change?: { start: string } | { stop: string }) => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setIssue("");
    try {
      const report = await fetchReport(view === "learning", controller.signal, change);
      if (!controller.signal.aborted) setData(report);
    } catch (e) {
      if (!controller.signal.aborted)
        setIssue(e instanceof Error ? e.message : "Could not load report.");
    }
    if (!controller.signal.aborted) {
      setBusy(false);
      current.current = null;
    }
  };
  useEffect(() => {
    void request();
    const timer = window.setInterval(() => {
      if (!document.hidden && !current.current) void request();
    }, 60000);
    return () => {
      window.clearInterval(timer);
      current.current?.abort();
    };
  }, [view, env]);
  const choice = (p: Preference) => (
    <div>
      <h4 className="font-medium">
        {project(p.project)} · {person(p.agent)} · {p.category}
      </h4>
      <p>
        {p.instance} · {p.previous} {ratio(p.baseline, p.baselineSize)} → {p.target}{" "}
        {ratio(p.successes, p.size)} verified first pass{p.economyTrial ? " · Lower estimated cost per verified task" : ""}
      </p>
    </div>
  );
  const trial = data?.trial;
  const active = trial && (trial.state === "observing" || trial.state === "retained");
  const rows = data?.results.filter((r) => !scope || r.project === scope) ?? [];
  return (
    <div className="mt-2 grid min-w-0 gap-3 leading-relaxed [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={muted}>
          {data ? "Updated " + new Date(data.now).toLocaleTimeString() : "Local task evidence"}
        </span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={busy}
          onClick={() => void request()}
        >
          {busy ? "Updating…" : "Refresh"}
        </Button>
      </div>
      {issue && <p role="alert">{issue}</p>}
      {data && data.providers && <ProviderEvidence rows={rows} providers={data.providers} person={person} project={project}/>}
      {data && view !== "routing" && (
        <>
          <select
            aria-label="Report project"
            value={scope}
            className={select}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="">All projects</option>
            {[...new Set(data.results.map((r) => r.project))].map((id) => (
              <option key={id} value={id}>
                {project(id)}
              </option>
            ))}
          </select>
          <p className={muted}>
            Up to 500 recent task assignments over 30 days. {rows.length} closed tasks in this view.
          </p>
          {rows.length > 0 ? (
            <Week rows={rows} now={data.now} />
          ) : (
            <p>Insufficient evidence for a weekly comparison.</p>
          )}
          {view === "learning" && (
            <Analysis
              rows={rows}
              data={
                scope
                  ? { ...data, memory: data.memory?.filter((m) => m.project === scope) ?? null }
                  : data
              }
              person={person}
              project={project}
              tasks={tasks}
            />
          )}
        </>
      )}
      {data && view !== "activity" && (
        <section className={part}>
          <h4 className="font-medium">Routing trials · All projects</h4>
          <p className={muted}>
            One trial at a time. Favor an approved model in close automatic choices for one agent
            and task category. Observe up to six assignments over seven days. Keep a clear
            improvement for up to 30 days from the start. Revert on regression, changed settings or
            insufficient evidence.
          </p>
          {trial && (
            <div className="grid gap-1.5">
              {choice(trial)}
              <p role="status">
                {trial.state} · {trial.reason} · {trial.issued} routing decisions · {trial.wins}/
                {trial.count} independent verified first passes
                {active ? " · until " + new Date(trial.until).toLocaleDateString() : ""}
              </p>
              {active && (
                <Button
                  type="button"
                  className="justify-self-start"
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => void request({ stop: trial.id })}
                >
                  Restore normal routing
                </Button>
              )}
            </div>
          )}
          {!data.automatic ? (
            <p>Automatic routing is off. Manage approved models in task routing settings.</p>
          ) : !active && !data.proposals.length ? (
            <p>
              Insufficient evidence for a new trial. Each model needs at least four independent
              tasks and a 20 percentage point difference in verified first passes.
            </p>
          ) : null}
          {data.proposals.map((p) => (
            <div className="grid gap-2" key={p.key}>
              {choice(p)}
              <Button
                className="justify-self-start"
                type="button"
                variant="outline"
                size="xs"
                disabled={busy || !!issue}
                onClick={() => void request({ start: p.key })}
              >
                Start 7-day trial
              </Button>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
export async function fetchReport(
  memory: boolean,
  signal: AbortSignal,
  change?: { start: string } | { stop: string },
) {
  const response = await fetch("/api/rag/intelligence", {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ memory: memory, ...change }),
    signal,
  });
  if (!response.ok)
    throw new Error(
      response.status === 409
        ? "The evidence changed. Refresh before trying again."
        : "Report unavailable. Refresh to try again.",
    );
  return (await response.json()) as IntelligenceReport;
}

export function WorkIntelligence(props: Props) {
  const [open, setOpen] = useState(false);
  if (!macDesktop) return null;
  return (
    <details
      className="min-w-0 border-t px-1 py-2.5 text-xs"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        {props.view === "learning"
          ? "Workspace performance and learning"
          : props.view === "activity"
            ? "Weekly task report"
            : "Model routing trials"}
      </summary>
      {open && <Report {...props} />}
    </details>
  );
}
