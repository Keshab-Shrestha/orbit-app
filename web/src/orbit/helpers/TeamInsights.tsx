import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { summarizePerformance, type WorkResult } from "@orbit/shared/agentPerformance";
import { useOrbitQuery, type Agent, type Skill, type Task, type OrbitApi } from "../api";
import { span } from "../automations/OperationProgress";
import { categoryOf, CATEGORY_LABELS } from "./taskCategory";
import { fetchReport } from "./WorkIntelligence";
import { useGoals } from "./useGoals";
import type { AgentLoad } from "./agentLoad";

const report = async () => (await fetchReport(false, new AbortController().signal)).results;
const loadMemory = (api: OrbitApi) => api.memory.list();
function keywords(s: string) {
  return new Set(
    (s.toLowerCase().match(/[\p{L}\p{N}+#-]{3,}/gu) ?? []).filter(
      (word) =>
        ![
          "and",
          "for",
          "the",
          "this",
          "from",
          "with",
          "that",
          "you",
          "your",
          "are",
          "can",
          "use",
          "task",
          "agent",
          "will",
          "into",
          "have",
          "all",
          "work",
        ].includes(word),
    ),
  );
}
function matches(tokens: Set<string>, text: string) {
  return [...keywords(text)].filter((word) => tokens.has(word));
}
function Results({ rows, agents }: { rows: readonly WorkResult[]; agents: readonly Agent[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full whitespace-nowrap text-left text-xs tabular-nums">
        <thead>
          <tr>
            {[
              "Agent",
              "Completed",
              "Verified",
              "First pass",
              "Avg. time",
              "Avg. tokens",
              "Avg. cost",
            ].map((h) => (
              <th key={h} className="py-2 pr-4 font-medium text-muted-foreground">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {agents.map((a) => {
            const sample = rows.filter((r) => r.agent === a.id);
            const stats = summarizePerformance(sample);
            const metered = sample.flatMap((r) => (r.cost == null ? [] : [r.cost]));
            return (
              <tr key={a.id} className="border-t">
                {[
                  a.name,
                  stats.scored
                    ? Math.round((100 * stats.completed) / stats.scored) +
                      "% · " +
                      stats.completed +
                      "/" +
                      stats.scored
                    : "—",
                  stats.completed ? stats.verified + "/" + stats.completed : "—",
                  stats.scored ? stats.first + "/" + stats.scored : "—",
                  stats.durationMs != null ? span(stats.durationMs) : "—",
                  stats.tokens != null ? Math.round(stats.tokens).toLocaleString() : "—",
                  metered.length
                    ? "$" +
                      (metered.reduce((sum, n) => sum + n, 0) / metered.length).toFixed(4) +
                      " · " +
                      metered.length +
                      " priced"
                    : "—",
                ].map((value, i) => (
                  <td className="py-2 pr-4" key={i}>
                    {value}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="text-muted-foreground">
        Recent 30 days · Provider interruptions excluded from scoring. Time uses completed runs.
        Missing usage and prices are excluded.
      </p>
    </div>
  );
}

export function TeamInsights({
  agents,
  skills,
  loads,
  task,
  open,
  create,
}: {
  agents: readonly Agent[];
  skills: readonly Skill[];
  loads: ReadonlyMap<string, AgentLoad>;
  task: Task | undefined;
  open: (id: string) => void;
  create: () => void;
}) {
  const data = useOrbitQuery(["tasks"], report);
  const [chosen, select] = useState<string[]>([]);
  const [kind, setKind] = useState("");
  const [text, write] = useState("");
  const query = task ? task.title + " " + task.detail : text;
  const tokens = useMemo(() => keywords(query), [query]);
  const category = (task && categoryOf(task.labels)) || kind;
  const filtered = useMemo(
    () => (data.data ?? []).filter((r) => !category || r.category === category),
    [data.data, category],
  );
  const relevant = useMemo(
    () => skills.filter((s) => !s.archived && matches(tokens, s.name).length),
    [skills, tokens],
  );
  const candidates = useMemo(
    () =>
      agents
        .map((a) => {
          const terms = matches(
            tokens,
            [
              a.role,
              a.soul,
              ...skills.filter((s) => a.skillIds.includes(s.id) && !s.archived).map((s) => s.name),
            ].join(" "),
          );
          const match = relevant.filter((s) => a.skillIds.includes(s.id));
          const load = loads.get(a.id);
          const stats = summarizePerformance(filtered.filter((r) => r.agent === a.id));
          const score =
            match.length * 4 +
            terms.length +
            (category && stats.scored >= 3 ? (stats.verified + stats.completed) / stats.scored : 0);
          return { a, score, match, terms, load, stats };
        })
        .sort((a, b) => b.score - a.score),
    [agents, skills, loads, tokens, relevant, category, filtered],
  );
  const busy = candidates.filter((c) => c.load?.state === "busy");
  const best = candidates.find(
    (c) => c.a.status === "idle" && c.load?.state === "available" && c.score > 0,
  );
  const missing = relevant.filter((s) => !best?.a.skillIds.includes(s.id));
  const complement =
    best &&
    candidates.find(
      (c) =>
        c !== best &&
        c.a.status === "idle" &&
        c.load?.state === "available" &&
        c.match.some((s) => missing.includes(s)),
    );
  const overlap =
    best &&
    candidates.find((c) => c !== best && c.terms.filter((t) => best.terms.includes(t)).length >= 2);
  const selected = agents.filter((a) => chosen.includes(a.id));
  return (
    <section className="bt-panel space-y-3 text-xs">
      <div className="bt-toolbar">
        <strong className="mr-auto text-[13px]">Team fit</strong>
        <select
          aria-label="Task category"
          value={category}
          disabled={!!task && !!categoryOf(task.labels)}
          onChange={(e) => setKind(e.target.value)}
        >
          <option value="">All categories</option>
          {Object.entries({ ...CATEGORY_LABELS, other: "Other" }).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        <button className="bt-action" type="button" onClick={data.reload}>
          Refresh evidence
        </button>
      </div>
      {task ? (
        <p>Matching · {task.title}</p>
      ) : (
        <input
          type="search"
          className="w-full rounded-lg border border-input bg-foreground/4 px-3 py-2 text-[13px]"
          aria-label="Describe a task"
          placeholder="Describe work to find a teammate"
          value={text}
          onChange={(e) => write(e.target.value)}
        />
      )}
      {busy.length > 0 && (
        <p>
          At capacity ·{" "}
          {busy.map((c) => c.a.name + " " + c.load?.active + "/" + c.load?.max).join(", ")}
        </p>
      )}
      {data.error && (
        <p role="status">Performance history unavailable. Matching roles and skills only.</p>
      )}
      {(query.trim() || category) && (
        <div className="space-y-1">
          {best ? (
            <>
              <button className="bt-action" type="button" onClick={() => open(best.a.id)}>
                Inspect {best.a.name}
              </button>
              <p>
                Available ·{" "}
                {[
                  best.terms.length &&
                    "Role or instructions match " + best.terms.slice(0, 6).join(", "),
                  best.match.length && "Skills include " + best.match.map((s) => s.name).join(", "),
                  category &&
                    best.stats.scored > 0 &&
                    best.stats.completed + "/" + best.stats.scored + " completed in " + category,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {missing.length > 0 && (
                <p>Potential skill gaps · {missing.map((s) => s.name).join(", ")}</p>
              )}
              {complement && (
                <p>
                  {complement.a.name} can complement {best.a.name} with{" "}
                  {complement.match
                    .filter((s) => missing.includes(s))
                    .map((s) => s.name)
                    .join(", ")}
                  .
                </p>
              )}
              {overlap && (
                <p>
                  {overlap.a.name} also covers{" "}
                  {overlap.terms
                    .filter((t) => best.terms.includes(t))
                    .slice(0, 5)
                    .join(", ")}
                  .
                </p>
              )}
            </>
          ) : (
            <p>No available agent has matching evidence.</p>
          )}
          {tokens.size > 0 && !candidates.some((c) => c.terms.length || c.match.length) && (
            <button type="button" className="bt-action" onClick={create}>
              No matching role or skill terms · Create specialist
            </button>
          )}
        </div>
      )}
      <details className="border-t border-(--bt-line) pt-3">
        <summary className="cursor-pointer font-medium">Compare agents · {selected.length} selected</summary>
        <div className="my-3 flex max-h-40 flex-wrap gap-2 overflow-auto">
          {agents.map((a) => (
            <label key={a.id} className="bt-action">
              <input
                type="checkbox"
                checked={chosen.includes(a.id)}
                onChange={(e) =>
                  select(e.target.checked ? [...chosen, a.id] : chosen.filter((id) => id !== a.id))
                }
              />
              {a.name}
            </label>
          ))}
        </div>
        {selected.length >= 2 ? (
          <Results rows={filtered} agents={selected} />
        ) : (
          <p>Choose two or more agents and a task category to compare similar work.</p>
        )}
      </details>
    </section>
  );
}

function MemoryMatches({ agent }: { agent: Agent }) {
  const memory = useOrbitQuery(["memory"], loadMemory);
  const terms = keywords(agent.role + " " + agent.name);
  const facts = memory.data?.filter((m) => m.kind === "fact" && matches(terms, m.text).length > 0);
  return (
    <div>
      {memory.error
        ? "Memory unavailable"
        : !facts
          ? "Reading facts…"
          : !facts.length
            ? "No matching facts."
            : facts.map((m) => (
                <p className="border-t py-2" key={m.id}>
                  {m.text}
                </p>
              ))}
    </div>
  );
}
export function AgentProfile({
  agent,
  tasks,
  agents,
}: {
  agent: Agent;
  tasks: readonly Task[];
  agents: readonly Agent[];
}) {
  const [tab, select] = useState("Overview");
  const { goals } = useGoals();
  const history = useOrbitQuery(["tasks"], report);
  const rows = (history.data ?? []).filter((r) => r.agent === agent.id);
  const assigned = tasks
    .filter((t) => t.agentId === agent.id)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const links = new Map<string, number>();
  const lessons = new Set<string>();
  for (const g of goals) {
    const team = new Set([g.managerAgentId, ...g.portions.map((p) => p.agentId)]);
    if (!team.has(agent.id)) continue;
    for (const id of team) if (id !== agent.id) links.set(id, 1 + (links.get(id) ?? 0));
    for (const p of g.portions)
      if (p.agentId === agent.id && p.execution?.lesson) lessons.add(p.execution.lesson);
  }
  const jobs = assigned.filter((t) =>
    tab === "History"
      ? ["failed", "done"].includes(t.state)
      : !["failed", "done"].includes(t.state),
  );
  return (
    <section className="space-y-2 text-xs">
      <div className="bt-choice flex-wrap">
        {[
          "Overview",
          "Intelligence",
          "Capabilities",
          "Performance",
          "Memory",
          "Relationships",
          "History",
        ].map((t) => (
          <button type="button" aria-pressed={tab === t} key={t} onClick={() => select(t)}>
            {t}
          </button>
        ))}
      </div>
      <div className="max-h-72 space-y-2 overflow-auto break-words py-1">
        {(tab === "Overview" || tab === "History") &&
          (jobs.length ? (
            jobs.map((t) => (
              <Link
                key={t.id}
                className="flex justify-between gap-2 border-b py-2"
                to="/orbit/work"
                search={{ tab: "board" }}
                hash={t.id}
              >
                <span>{t.title}</span>
                <span className="shrink-0">{t.state}</span>
              </Link>
            ))
          ) : (
            <p>No matching board tasks.</p>
          ))}
        {tab === "Capabilities" && (
          <p>
            {agent.skillIds.length} assigned skills · Browser{" "}
            {agent.browser ? "enabled" : "disabled"} ·{" "}
            {agent.folderGrants.length ? agent.folderGrants.join(", ") : "No folder grants"}
          </p>
        )}
        {tab === "Intelligence" && (
          <>
            <p>
              {agent.model || "Follows the default model"} · {agent.maxRuns} parallel runs · Soul v
              {agent.soulVersion}
            </p>
            <p>
              Recent routes ·{" "}
              {[
                ...new Set(
                  rows.map(
                    (r) => r.model + " · " + r.category + (r.automatic ? " (automatic)" : ""),
                  ),
                ),
              ].join(", ") || "No recorded routes"}
            </p>
            <p className="whitespace-pre-wrap">{agent.soul}</p>
          </>
        )}
        {tab === "Performance" &&
          (history.error ? (
            "History unavailable"
          ) : history.data ? (
            <Results agents={[agent]} rows={rows} />
          ) : (
            "Loading performance…"
          ))}
        {tab === "Memory" && (
          <>
            <strong>Lessons from assignments</strong>
            {[...lessons].map((t) => (
              <p key={t}>{t}</p>
            ))}
            {!lessons.size && <p>No recorded lessons.</p>}
            <strong>Facts matching name or role</strong>
            <MemoryMatches agent={agent} />
          </>
        )}
        {tab === "Relationships" && (
          <>
            <p>Reports to {agents.find((a) => a.id === agent.reportsTo)?.name || "you"}</p>
            {[...links]
              .sort((a, b) => b[1] - a[1])
              .map(([id, n]) => (
                <p key={id}>
                  {agents.find((a) => a.id === id)?.name || "Former teammate"} · {n} shared goals
                </p>
              ))}
          </>
        )}
      </div>
    </section>
  );
}
