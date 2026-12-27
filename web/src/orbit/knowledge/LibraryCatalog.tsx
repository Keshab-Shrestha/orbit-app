import { useDeferredValue, useMemo, useState } from "react";
import { Star, FolderPlus } from "lucide-react";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentQuery } from "../../state/query";
import { useOrbitQuery, type OrbitApi } from "../api";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { Inspect } from "../ui/ReviewPanel";
import type { LibraryTab } from "../pageTabs";
import { runsBySkill } from "./skillUsageModel";
import { SkillUsage } from "./SkillUsage";
import { useCollection } from "./useCollection";

type Asset = {
  id: string;
  tab: LibraryTab;
  name: string;
  description: string;
  kind: string;
  agents: readonly string[];
  automatic?: readonly string[] | undefined;
  issue?: boolean;
  access: string;
  updated?: number;
};
const key = (r: Asset) => JSON.stringify([r.tab, r.id]);
async function load(api: OrbitApi) {
  const [skills, plugins, apps, agents] = await Promise.allSettled([
    api.skills.list(),
    api.plugins.list(),
    api.apps.list(),
    api.agents.list(),
  ]);
  const rows: Asset[] = [];
  if (skills.status === "fulfilled")
    for (const s of skills.value) {
      if (s.archived) continue;
      rows.push({
        id: s.id,
        name: s.name,
        tab: "skills",
        description: s.description,
        kind: s.id.startsWith("user:")
          ? "Shared skill"
          : s.source === "hub"
            ? "Community skill"
            : s.readOnly
              ? "Project skill"
              : "My skill",
        agents: [...new Set([...s.agentIds, ...(s.automaticAgentIds ?? [])])],
        automatic: s.automaticAgentIds,
        access: s.readOnly ? "Read only" : s.backup ? "Backup available" : "Installed",
      });
    }
  if (plugins.status === "fulfilled")
    for (const p of plugins.value)
      rows.push({
        tab: "plugins",
        id: p.id,
        name: p.name,
        description: p.tools.join(", "),
        kind: p.kind === "mcp" ? "MCP server" : "Skill pack",
        agents: p.agentIds,
        access: [
          p.enabled ? p.status : "Off",
          p.trusted ? "Trusted" : "Ask first",
          p.tools.length + " tools",
        ].join(" · "),
        issue: p.status === "failed" || (p.enabled && p.status === "untested"),
      });
  if (apps.status === "fulfilled")
    for (const a of apps.value)
      rows.push({
        tab: "artifacts",
        id: a.id,
        name: a.name,
        description: a.description,
        kind: a.kind.toUpperCase() + " artifact",
        agents: [],
        access: "v" + a.version + " · " + (a.canAsk ? "Can ask Orbit" : "No Orbit questions"),
        updated: a.updatedAt,
      });
  const unavailable = [skills, plugins, apps, agents].flatMap((r, i) =>
    r.status === "rejected" ? [["skills", "plugins", "artifacts", "agents"][i]] : [],
  );
  const roster = new Map<string, string>();
  if (agents.status === "fulfilled") for (const a of agents.value) roster.set(a.id, a.name);
  const names = new Map<string, string>();
  const pairs = new Map<string, string>();
  for (const r of rows) {
    const id = r.tab + " " + r.name.normalize("NFC").trim().toLowerCase();
    const first = names.get(id);
    if (!first) names.set(id, r.id);
    else if (first !== r.id) {
      pairs.set(key(r), first);
      pairs.set(key({ ...r, id: first }), r.id);
    }
  }
  return { rows, roster, unavailable, pairs };
}
const sections = ["All", "Starred", "Used skills", "Unassigned", "Review plugins", "Same name"];
export function LibraryCatalog({
  term,
  pick,
}: {
  term: string;
  pick: (tab: LibraryTab, id: string) => void;
}) {
  const env = usePrimaryEnvironmentId();
  const query = useOrbitQuery(["skills", "plugins", "apps", "agents"], load);
  const runs = useEnvironmentQuery(
    env ? serverEnvironment.taskRuns({ environmentId: env, input: {} }) : null,
  );
  const usage = useMemo(() => runsBySkill(runs.data?.runs ?? []), [runs.data]);
  const favorites = useCollection("library-stars");
  const tags = useCollection("library-collections");
  const [collection, setCollection] = useState("");
  const [name, rename] = useState("");
  const [section, show] = useState("All");
  const [kind, group] = useState("");
  const [agent, choose] = useState("");
  const [sort, order] = useState("Name");
  const [count, setCount] = useState(28);
  const [editing, edit] = useState("");
  const filter = useDeferredValue(term.trim().toLowerCase());
  const collections = useMemo(() => {
    const groups = new Map<string, Set<string>>();
    for (const value of tags.ids) {
      try {
        const tuple: unknown = JSON.parse(value);
        if (
          !Array.isArray(tuple) ||
          tuple.length !== 2 ||
          !tuple.every((i) => typeof i === "string")
        )
          continue;
        const [label, id] = tuple;
        if (!label || !id) continue;
        if (!groups.has(label)) groups.set(label, new Set());
        groups.get(label)?.add(id);
      } catch {}
    }
    return groups;
  }, [tags.ids]);
  const data = query.data;
  const active = collections.get(collection);
  const matches = useMemo(() => {
    if (!data) return [];
    const recent = (r: Asset) =>
      r.updated ??
      (r.tab === "skills" ? Date.parse(usage.get(r.id)?.[0]?.startedAt ?? "") || 0 : 0);
    const terms = filter.split(/\s+/);
    return data.rows
      .filter((r) => {
        if (
          (kind && r.kind !== kind) ||
          (agent && !r.agents.includes(agent)) ||
          (active && !active.has(key(r)))
        )
          return false;
        if (
          (section === "Starred" && !favorites.ids.has(key(r))) ||
          (section === "Used skills" && (r.tab !== "skills" || !usage.has(r.id))) ||
          (section === "Unassigned" && (r.tab === "artifacts" || r.agents.length)) ||
          (section === "Review plugins" && !r.issue) ||
          (section === "Same name" && !data.pairs.has(key(r)))
        )
          return false;
        const text = [
          r.name,
          r.kind,
          r.id,
          r.description,
          r.access,
          ...r.agents.map((id) => data.roster.get(id)),
        ]
          .join(" ")
          .toLowerCase();
        return terms.every((t) => text.includes(t));
      })
      .sort(
        (a, b) =>
          (sort === "Recent"
            ? recent(b) - recent(a)
            : sort === "Assignments"
              ? b.agents.length - a.agents.length
              : sort === "Skill runs"
                ? (b.tab === "skills" ? (usage.get(b.id)?.length ?? 0) : 0) -
                  (a.tab === "skills" ? (usage.get(a.id)?.length ?? 0) : 0)
                : 0) || a.name.localeCompare(b.name),
      );
  }, [data, section, agent, kind, usage, active, favorites.ids, filter, sort]);
  const visible = matches.slice(0, count);
  useVoiceTarget(JSON.stringify([term, visible.map(key)]));
  useVoiceActions([
    {
      phrases: ["read library results"],
      run: () =>
        visible
          .slice(0, 10)
          .map((r, i) => i + 1 + ". " + r.name + ". " + r.kind)
          .join(". ") || "No results loaded.",
    },
    ...visible.map((r, i) => ({
      phrases: ["open library result " + (i + 1)],
      run: () => {
        if (filter !== term.trim().toLowerCase()) return "Search in progress.";
        pick(r.tab, r.id);
        return r.name;
      },
    })),
  ]);
  if (!data)
    return (
      <p>
        {query.error ? "Library unavailable." : "Reading Library…"}{" "}
        <button type="button" onClick={query.reload} className="underline">
          Refresh
        </button>
      </p>
    );
  return (
    <div className="bt-panel space-y-3 text-xs">
      <div className="bt-choice">
        {sections.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={s === section}
            onClick={() => {
              show(s);
              setCount(28);
            }}
          >
            {s}
          </button>
        ))}
      </div>
      <div className="bt-toolbar justify-start!">
        <select aria-label="Asset type" value={kind} onChange={(e) => group(e.target.value)}>
          <option value="">All types</option>
          {[...new Set(data.rows.map((r) => r.kind))].sort().map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <select aria-label="Assigned agent" value={agent} onChange={(e) => choose(e.target.value)}>
          <option value="">All agents</option>
          {[...data.roster].map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <select
          aria-label="Collection"
          value={collection}
          onChange={(e) => setCollection(e.target.value)}
        >
          <option value="">All collections</option>
          {[...collections.keys()].map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <select aria-label="Sort catalog" value={sort} onChange={(e) => order(e.target.value)}>
          {["Name", "Recent", "Assignments", "Skill runs"].map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <button
          className="bt-action ml-auto"
          type="button"
          onClick={() => {
            choose("");
            setCollection("");
            group("");
            order("Name");
            show("All");
            setCount(28);
          }}
        >
          Reset filters
        </button>
      </div>
      <div className="bt-toolbar text-muted-foreground">
        <span role="status">
          {matches.length} results
          {data.unavailable.length ? " · Unavailable " + data.unavailable.join(", ") : ""}
          {!runs.data ? " · Usage unavailable" : ""}
        </span>
        <button className="bt-action" type="button" onClick={query.reload}>
          Refresh
        </button>
      </div>
      {sort === "Recent" && (
        <p>Sorted by last recorded skill use or artifact update. Items with no timestamp follow.</p>
      )}
      {(favorites.session || tags.session) && (
        <p>Collections and stars are temporary on this device.</p>
      )}
      <div
        className="max-h-[46dvh] overflow-auto rounded-(--surface-radius) border"
        aria-busy={filter !== term.trim().toLowerCase()}
      >
        {visible.map((r, i) => {
          const id = key(r);
          const history = r.tab === "skills" ? usage.get(r.id) : null;
          const groups = [...collections].filter(([, ids]) => ids.has(id)).map(([name]) => name);
          const area = r.tab === "artifacts" ? "apps" : r.tab;
          function assign(label: string) {
            const tuple = JSON.stringify([label, id]);
            if (label === collection && tags.ids.has(tuple) && active?.size === 1)
              setCollection("");
            tags.toggle(tuple);
          }
          return (
            <div key={id} className="bt-catalog-row space-y-1 border-b px-3 py-2 last:border-0">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  title="Star"
                  className="bt-action"
                  aria-label={"Star " + r.name}
                  aria-pressed={favorites.ids.has(id)}
                  onClick={() => favorites.toggle(id)}
                >
                  <Star size={14} fill={favorites.ids.has(id) ? "currentColor" : "none"} />
                </button>
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate text-left font-medium hover:underline"
                  onClick={() => pick(r.tab, r.id)}
                >
                  {i + 1}. {r.name}
                </button>
                <span className="text-muted-foreground">
                  {r.kind} · {r.access}
                </span>
                <button
                  className="bt-action"
                  type="button"
                  aria-expanded={editing === id}
                  aria-label={"Collections for " + r.name}
                  onClick={() => {
                    edit(editing === id ? "" : id);
                    rename("");
                  }}
                >
                  <FolderPlus size={14} />
                </button>
                <Inspect area={area} id={r.id} compact />
                {data.pairs.has(id) && (
                  <Inspect area={area} id={r.id} second={data.pairs.get(id)!} />
                )}
              </div>
              <p className="line-clamp-2 break-words text-muted-foreground">{r.description}</p>
              <div className="flex flex-wrap gap-2">
                {r.tab !== "artifacts" && (
                  <details>
                    <summary className="cursor-pointer">
                      {r.agents.length} assigned
                      {r.automatic?.length ? " · " + r.automatic.length + " automatic" : ""}
                    </summary>
                    {r.agents.map((a) => (
                      <button key={a} type="button" className="bt-action" onClick={() => choose(a)}>
                        {data.roster.get(a) ?? "Unknown agent"}
                        {r.automatic?.includes(a) ? " · automatic" : ""}
                      </button>
                    ))}
                  </details>
                )}
                {history && (
                  <details>
                    <summary className="cursor-pointer">{history.length} recorded runs</summary>
                    <SkillUsage runs={history} unavailable={false} />
                  </details>
                )}
                {r.updated && <span>{new Date(r.updated).toLocaleDateString()}</span>}
                {groups.map((g) => (
                  <button
                    type="button"
                    className="underline"
                    key={g}
                    onClick={() => setCollection(g)}
                  >
                    {g}
                  </button>
                ))}
              </div>
              {editing === id && (
                <div className="flex flex-wrap items-center gap-2 rounded border p-2">
                  {[...collections.keys()].map((label) => (
                    <button
                      key={label}
                      className="bt-action"
                      type="button"
                      aria-pressed={groups.includes(label)}
                      onClick={() => assign(label)}
                    >
                      {label}
                    </button>
                  ))}
                  <input
                    className="min-w-0 rounded border p-1"
                    maxLength={48}
                    value={name}
                    onChange={(e) => rename(e.target.value)}
                    placeholder="New collection"
                    aria-label="New collection"
                  />
                  <button
                    className="bt-action"
                    type="button"
                    disabled={!name.trim() || collections.has(name.trim())}
                    onClick={() => {
                      assign(name.trim());
                      rename("");
                    }}
                  >
                    Create and add
                  </button>
                </div>
              )}
            </div>
          );
        })}
        {matches.length > count && (
          <button type="button" className="bt-action" onClick={() => setCount(count + 28)}>
            Show more · {matches.length - count} remaining
          </button>
        )}
      </div>
    </div>
  );
}
