import { useEffect, useState } from "react";
import { summarizePerformance, type AgentOutcome } from "@orbit/shared/agentPerformance";
import { CATEGORY_LABELS } from "./taskCategory";
import type { Agent } from "../api";

const ratio = (count: number, total: number) =>
  total ? Math.round((count * 100) / total) + "% · " + count + "/" + total : "—";
function duration(ms: number | null) {
  if (ms === null) return "—";
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return seconds + "s";
  if (seconds >= 3600) return Math.floor(seconds / 3600) + "h " + Math.floor((seconds % 3600) / 60) + "m";
  return Math.floor(seconds / 60) + "m " + (seconds % 60) + "s";
}
const categoryNames: Record<string, string> = { ...CATEGORY_LABELS, other: "Other" };
const select = "min-w-0 max-w-full rounded-md border bg-background px-2 py-1";

export function AgentEvaluation({ agent, agents }: { agent: string; agents: readonly Agent[] }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<AgentOutcome[]>();
  const [problem, setProblem] = useState(false);
  const [refresh, request] = useState(0);
  const [kind, setKind] = useState("");
  const [model, setModel] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setProblem(false);
    setRows(undefined);
    void fetch("/api/rag/agent-performance", { signal: controller.signal, cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error();
        const result = (await r.json()) as { rows: AgentOutcome[] };
        if (!controller.signal.aborted) setRows(result.rows);
      })
      .catch(() => {
        if (!controller.signal.aborted) setProblem(true);
      });
    return () => controller.abort();
  }, [open, refresh]);
  const categories = [...new Set(rows?.map((r) => r.category))].sort();
  const filterKind = categories.includes(kind) ? kind : "";
  const categoryRows = (rows ?? []).filter((r) => !filterKind || r.category === filterKind);
  const models = [...new Set(categoryRows.map((r) => r.model))].sort();
  const filterModel = models.includes(model) ? model : "";
  const filtered = categoryRows.filter((r) => !filterModel || r.model === filterModel);
  const stats = summarizePerformance(filtered.filter((r) => !agent || r.agent === agent));
  const groups = new Map<string, AgentOutcome[]>();
  for (const row of filtered) {
    const group = groups.get(row.agent) ?? [];
    group.push(row);
    groups.set(row.agent, group);
  }
  return (
    <details className="border-t pt-2" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">Delegation performance · Last 30 days</summary>
      {open && (
        <div className="mt-3 grid gap-3 leading-relaxed">
          <div className="flex flex-wrap items-center gap-2">
            <select
              className={select}
              value={filterKind}
              aria-label="Task category"
              onChange={(e) => {
                setKind(e.target.value);
                setModel("");
              }}
            >
              <option value="">All categories</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {categoryNames[c] ?? c}
                </option>
              ))}
            </select>
            <select
              className={select}
              value={filterModel}
              aria-label="Model used"
              onChange={(e) => setModel(e.target.value)}
            >
              <option value="">All models</option>
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="ml-auto rounded-md px-2 py-1 hover:bg-muted"
              onClick={() => request((r) => r + 1)}
            >
              Refresh
            </button>
          </div>
          {problem ? (
            <p role="status">Performance history unavailable. Routing can still use roles and skills.</p>
          ) : !rows ? (
            <p role="status">Reading completed assignments…</p>
          ) : !stats.total ? (
            <p>No finished assignments match these filters.</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ["Completed runs", ratio(stats.completed, stats.scored)],
                  ["First pass", ratio(stats.first, stats.scored)],
                  ["Needed input", ratio(stats.assisted, stats.scored)],
                  ["Verified by checks", ratio(stats.verified, stats.completed)],
                  ["Marked done", ratio(stats.accepted, stats.completed)],
                  ["Mean completion", duration(stats.durationMs)],
                  ["Mean tokens", stats.tokens === null ? "—" : Math.round(stats.tokens).toLocaleString()],
                  [
                    "Rating",
                    stats.rating === null
                      ? "Unrated"
                      : stats.rating.toFixed(1) + "/5 · " + stats.rated + " rated",
                  ],
                ].map(([label, value]) => (
                  <div key={label}>
                    <span className="text-muted-foreground">{label}</span>
                    <div className="text-sm font-semibold">{value}</div>
                  </div>
                ))}
              </div>
              <p className="text-muted-foreground">
                {stats.total} finished · {stats.failed} failed · {stats.provider} provider interruptions
                excluded from scoring · {stats.metered} with complete token counts
              </p>
              {stats.repeated.length > 0 && (
                <p>
                  Recurring issues · {stats.repeated.map(([name, count]) => name + " × " + count).join(" · ")}
                </p>
              )}
              {!agent && groups.size > 1 && (
                <details>
                  <summary className="cursor-pointer">Compare agents</summary>
                  <ul className="mt-1 max-h-60 divide-y overflow-y-auto">
                    {agents
                      .filter((a) => groups.has(a.id))
                      .map((a) => {
                        const s = summarizePerformance(groups.get(a.id)!);
                        return (
                          <li className="flex flex-wrap justify-between gap-1 py-1.5" key={a.id}>
                            <span className="font-medium">{a.name}</span>
                            <span className="text-muted-foreground">
                              {s.scored
                                ? s.first +
                                  "/" +
                                  s.scored +
                                  " first pass · " +
                                  s.verified +
                                  " verified · " +
                                  s.assisted +
                                  " needed input"
                                : "No scored outcomes"}
                            </span>
                          </li>
                        );
                      })}
                  </ul>
                </details>
              )}
            </>
          )}
          <details className="text-muted-foreground">
            <summary className="cursor-pointer">How Orbit chooses an agent</summary>
            <p className="mt-2">
              Automatic assignments match the role, SOUL.md and skills first. At least three scored outcomes
              in this project can adjust close matches. Similar tasks on the same model carry the most weight.
              Idle agents get a small preference. Explicit choices always take priority.
            </p>
            <p className="mt-1">
              This view covers up to 500 recent assignments across active projects. One latest run per task
              counts. Categories come from the Board or are estimated from titles. First pass means completion
              without a retry, revision or answered question. Approvals and sign-ins are excluded from help
              requests.
            </p>
            <p className="mt-1">
              A finished response can still await review. Verification requires a recorded successful check
              after the last edit. Time and main-agent token counts cover the latest attempt and its
              continuations. Missing usage stays unknown.
            </p>
          </details>
        </div>
      )}
    </details>
  );
}
