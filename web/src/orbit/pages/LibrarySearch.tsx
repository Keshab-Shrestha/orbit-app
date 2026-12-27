import { macDesktop } from "../../lib/macDefaults";
import { lazy, Suspense, useState } from "react";
const Catalog = lazy(() =>
  import("../knowledge/LibraryCatalog").then((m) => ({ default: m.LibraryCatalog })),
);
import { useOrbitQuery, type OrbitApi } from "../api";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import type { LibraryTab } from "../pageTabs";

async function index(api: OrbitApi) {
  const [skills, plugins, apps] = await Promise.allSettled([
    api.skills.list(),
    api.plugins.list(),
    api.apps.list(),
  ]);
  const rows: { id: string; name: string; description: string; tab: LibraryTab }[] = [];
  if (skills.status === "fulfilled")
    for (const s of skills.value)
      if (!s.archived)
        rows.push({ id: s.id, name: s.name, description: s.description, tab: "skills" });
  if (plugins.status === "fulfilled")
    for (const p of plugins.value)
      rows.push({
        id: p.id,
        name: p.name,
        description: [
          p.enabled ? "Enabled" : "Off",
          p.trusted ? "Trusted" : "Ask first",
          p.agentIds.length + " agents",
          p.tools.join(", "),
        ].join(" · "),
        tab: "plugins",
      });
  if (apps.status === "fulfilled")
    for (const a of apps.value)
      rows.push({
        id: a.id,
        name: a.name,
        description: "v" + a.version + " · " + a.description,
        tab: "artifacts",
      });
  return { rows, partial: [skills, plugins, apps].some((result) => result.status === "rejected") };
}
function Results({ term, pick }: { term: string; pick: (tab: LibraryTab, id: string) => void }) {
  const query = useOrbitQuery(["skills", "plugins", "apps"], index);
  const matches =
    query.data?.rows.filter((r) =>
      (r.name + " " + r.description).toLowerCase().includes(term.toLowerCase()),
    ) ?? [];
  useVoiceTarget(JSON.stringify([term, matches.map((r) => [r.tab, r.id])]));
  useVoiceActions([
    {
      phrases: ["read library results"],
      run: () =>
        matches
          .slice(0, 10)
          .map((r, i) => i + 1 + ". " + r.name + ". " + r.tab)
          .join(". ") || "No results loaded.",
    },
    ...matches.map((r, i) => ({
      phrases: ["open library result " + (i + 1)],
      run: () => {
        pick(r.tab, r.id);
        return r.name;
      },
    })),
  ]);
  return (
    <div className="max-h-64 overflow-y-auto rounded-lg border bg-card text-sm">
      <p className="p-2 text-xs text-muted-foreground" role="status">
        {query.status === "loading"
          ? "Searching…"
          : query.status === "error"
            ? "Search unavailable"
            : matches.length + " matches"}
        {query.data?.partial ? " · Some sources unavailable" : ""}
      </p>
      {matches.map((r, i) => (
        <button
          key={r.tab + r.id}
          className="block w-full px-3 py-2 text-left hover:bg-muted"
          onClick={() => pick(r.tab, r.id)}
        >
          {i + 1}　{r.name} · {r.tab}
          {r.tab === "skills" && r.id.startsWith("user:") ? " · Shared / " + r.id.slice(5) : ""}
          <span className="block truncate text-xs text-muted-foreground">{r.description}</span>
        </button>
      ))}
    </div>
  );
}
export function LibrarySearch({
  pick,
  expanded = false,
  reveal,
}: {
  expanded?: boolean;
  reveal?: () => void;
  pick: (tab: LibraryTab, id: string) => void;
}) {
  const [term, setTerm] = useState("");
  useVoiceActions([
    {
      phrases: ["search library"],
      prefix: "search library",
      run: (value) => {
        reveal?.();
        setTerm(value);
        return "Searching library. Say read library results.";
      },
    },
    {
      phrases: ["clear library search"],
      run: () => {
        setTerm("");
        return "Cleared";
      },
    },
  ]);
  return (
    <div className="space-y-2">
      <input
        type="search"
        aria-label="Search library"
        className="w-full rounded-(--surface-radius) border bg-foreground/2 px-3 py-2.5 text-ui focus-visible:outline-ring"
        placeholder="Search saved skills, plugins and artifacts…"
        value={term}
        onChange={(e) => setTerm(e.target.value)}
      />
      {expanded ? (
        <Suspense fallback="Loading catalog…">
          <Catalog
            term={term}
            pick={(tab, id) => {
              setTerm("");
              pick(tab, id);
            }}
          />
        </Suspense>
      ) : (
        (!macDesktop || !reveal) &&
        term.trim() && (
          <Results
            term={term.trim()}
            pick={(tab, id) => {
              setTerm("");
              pick(tab, id);
            }}
          />
        )
      )}
    </div>
  );
}
