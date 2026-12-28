import { useMemo, useState } from "react";
import type { IntelligenceReport, WorkResult } from "@orbit/shared/agentPerformance";
import { providerInsights } from "./providerInsights";
import { time } from "./workInsights";

export function ProviderEvidence({ rows, providers, person, project }: {
  rows: WorkResult[];
  providers: IntelligenceReport["providers"];
  person: (id: string) => string;
  project: (id: string) => string;
}) {
  const [expanded, setExpanded] = useState(false);
  const {pressure, options} = useMemo(() => providerInsights(rows, providers), [rows, providers]);
  if (!rows.length) return null;
  return <details className="rounded-lg border border-border p-3 text-xs" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">
      Provider performance · {pressure.length ? pressure.length + " with recent issues" : "Assignment details"}
    </summary>
    {expanded && <div className="mt-2 grid gap-2">
      {pressure.map(p => <p key={p.instance}>{p.instance} · Last {p.size} assignments · {p.limits} rate limits · {p.failures} other provider failures</p>)}
      {options.map(o => <p key={JSON.stringify([o.project,o.agent,o.category,o.instance])}>
        {project(o.project)} · {person(o.agent)} · {o.category} · {o.instance}. Consider {o.fast.model} for similar work.
        Median verified first pass {time(o.fast.median)} ({o.fast.count} tasks) vs {time(o.slow.median)} with {o.slow.model} ({o.slow.count} tasks).
      </p>)}
      <p className="text-muted-foreground">Elapsed time includes tools and waits. Costs are estimates for the main agent. Suggestions leave routing unchanged.</p>
      <ul className="max-h-60 divide-y divide-border overflow-auto">
        {rows.slice().sort((a,b) => b.ended - a.ended).map((r,index) => <li key={r.task+":"+index} className="grid gap-1 py-2">
          <span>{person(r.agent)} · {r.category} · {r.model} · {r.outcome}</span>
          <span className="text-muted-foreground">{project(r.project)} · {new Date(r.ended).toLocaleString()} · {time(r.durationMs)} · {r.cost == null ? "Cost unknown" : "$" + r.cost.toFixed(4)} · {r.tokens == null ? "Tokens unknown" : r.tokens.toLocaleString() + " tokens"}</span>
        </li>)}
      </ul>
    </div>}
  </details>;
}
