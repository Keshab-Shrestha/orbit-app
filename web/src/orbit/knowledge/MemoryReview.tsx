import { PinIcon, PinOffIcon } from "lucide-react";
import { useState, useMemo, useDeferredValue } from "react";
import { pickRecall, words, overlap } from "@orbit/shared/workflowMemoryRecall";
import { useClientSettings } from "../../hooks/useSettings";
import { macDesktop } from "../../lib/macDefaults";
import { Button } from "../../components/ui/button";
import type { MemoryFact } from "../api";
import { dayKey as date } from "./time";
import { Inspect } from "../ui/ReviewPanel";
import { useCollection } from "./useCollection";
import { countByKind, filterMemory, type MemoryFilter } from "./memoryModel";

const blank: readonly MemoryFact[] = [];
const source = (r: MemoryFact) => r.sourceRef?.title || r.source;
export function RecallPreview({ rows }: { rows: readonly MemoryFact[] }) {
  const [text, type] = useState("");
  const query = useDeferredValue(text.trim());
  const enabled = useClientSettings((s) => s.useMemoryInRuns);
  const result = useMemo(() => (query ? pickRecall(rows, query) : null), [rows, query]);
  const terms = words(query);
  return (
    <details className="mt-2">
      <summary className="cursor-pointer font-medium">
        Preview task recall · {enabled ? "On" : "Off"}
      </summary>
      <p className="my-2 text-muted-foreground">
        Try a task locally against all saved facts. This preview sends nothing to a model. Pins only
        organize this view.
      </p>
      <textarea
        className="w-full rounded-lg border p-2"
        aria-label="Task to preview"
        placeholder="What would Orbit recall for this task?"
        value={text}
        onChange={(e) => type(e.target.value)}
      />
      {result && (
        <div aria-busy={query !== text.trim()}>
          <p role="status">
            {enabled ? "Selected" : "If enabled"} · {result.picked.length} facts ·{" "}
            {result.excluded.filter((s) => s.reason === "over_budget").length} over budget ·{" "}
            {result.excluded.filter((s) => s.reason === "over_count").length} over count
          </p>
          {result.picked.map((s) => {
            const count = overlap(words(s.text), terms);
            return (
              <div key={s.id} className="space-y-1 border-t py-2">
                <div className="bt-toolbar">
                  <strong>{count ? count + " matching terms" : "Recent fallback"}</strong>
                  <Inspect area="memory" id={s.id} compact />
                </div>
                <p className="break-words">{s.text}</p>
              </div>
            );
          })}
        </div>
      )}
    </details>
  );
}
export function useMemoryReview(
  rows: readonly MemoryFact[] = blank,
  filter: MemoryFilter,
  search: string,
  now: Date,
) {
  const pins = useCollection("memory");
  const [view, choose] = useState("All");
  const [origin, select] = useState("");
  const [since, from] = useState("");
  const [until, to] = useState("");
  const [order, sort] = useState("Newest");
  const [more, setMore] = useState({ key: "", count: 60 });
  const deferred = useDeferredValue(search);
  const term = macDesktop ? deferred : search;
  const stats = useMemo(() => {
    const duplicates = new Map<string, string>();
    const seen = new Map<string, string>();
    const sources = new Set<string>();
    const old = new Set<string>();
    for (const item of macDesktop ? rows : blank) {
      sources.add(source(item));
      if (now.getTime() - Date.parse(item.createdAt) > 90 * 86400000) old.add(item.id);
      const text = item.text.normalize("NFC").trim().replace(/\s+/g, " ");
      if (!text) continue;
      const other = seen.get(text);
      if (other) {
        duplicates.set(item.id, other);
        if (!duplicates.has(other)) duplicates.set(other, item.id);
      } else seen.set(text, item.id);
    }
    return {
      counts: countByKind(rows),
      duplicates,
      old,
      sources: [...sources].filter(Boolean).sort(),
    };
  }, [rows, now]);
  const visible = useMemo(() => {
    const all = filterMemory(rows, filter, term);
    if (!macDesktop) return all;
    const out = all.filter(
      (r) =>
        (!origin || source(r) === origin) &&
        (!since || date(r.createdAt) >= since) &&
        (!until || date(r.createdAt) <= until) &&
        (view === "All" ||
          (view === "Pinned" && pins.ids.has(r.id)) ||
          (view === "Duplicate text" && stats.duplicates.has(r.id)) ||
          (view === "90+ days" && stats.old.has(r.id)) ||
          (view === "From chat" && r.sourceRef?.threadId)),
    );
    // Pinned records come first. Inside each group the date decides.
    out.sort(
      (a, b) =>
        Number(pins.ids.has(b.id)) - Number(pins.ids.has(a.id)) ||
        (Date.parse(a.createdAt) - Date.parse(b.createdAt)) * (order === "Oldest" ? 1 : -1),
    );
    return out;
  }, [filter, term, origin, since, until, view, pins.ids, rows, order, stats]);
  const key = JSON.stringify([term, filter, view, origin, since, until, order]);
  const limit = !macDesktop ? Infinity : more.key === key ? more.count : 60;
  const kept = visible.filter((r) => r.kind !== "episode"),
    episodes = visible.filter((r) => r.kind === "episode");
  const reset = () => {
    choose("All");
    select("");
    from("");
    to("");
    sort("Newest");
  };
  const applied = [
    view !== "All" && view,
    origin,
    (since || until) && `${since || "Start"} – ${until || "Today"}`,
    order !== "Newest" && "Oldest first",
  ].filter(Boolean);
  const tools = macDesktop && (
    <details className="text-xs">
      <summary className="cursor-pointer text-muted-foreground">
        Sort and filter{applied.length ? " · " + applied.join(" · ") : ""}
      </summary>
      <div className="mt-2 space-y-2">
      <div className="bt-choice">
        {["All", "Pinned", "Duplicate text", "90+ days", "From chat"].map((v) => (
          <button type="button" aria-pressed={view === v} key={v} onClick={() => choose(v)}>
            {v}
            {v === "Duplicate text" ? " · " + stats.duplicates.size : ""}
          </button>
        ))}
      </div>
      <div className="bt-toolbar">
        <select
          className="min-w-0 max-w-[55%] truncate"
          value={origin}
          onChange={(e) => select(e.target.value)}
          aria-label="Memory source"
        >
          <option value="">All sources</option>
          {stats.sources.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select value={order} onChange={(e) => sort(e.target.value)} aria-label="Fact order">
          {["Newest", "Oldest"].map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
        <button type="button" className="underline" onClick={reset}>
          Reset filters
        </button>
      </div>
      <details>
        <summary className="cursor-pointer">
          Date range {since || until ? (since || "Start") + " – " + (until || "Today") : ""} ·{" "}
          {visible.length} results
        </summary>
        <div className="mt-1 flex flex-wrap gap-2">
          <label>
            From <input type="date" value={since} onChange={(e) => from(e.target.value)} />
          </label>
          <label>
            Through <input type="date" value={until} onChange={(e) => to(e.target.value)} />
          </label>
        </div>
        {since && until && since > until && (
          <p role="alert">Choose an end date on or after the start.</p>
        )}
      </details>
      {view === "Duplicate text" && (
        <p>
          Same wording after normalizing spaces. Compare sources before you forget a
          copy.
        </p>
      )}
      {pins.session && <p>Pins are temporary on this device.</p>}
      </div>
    </details>
  );
  function actions(row: MemoryFact) {
    const other = stats.duplicates.get(row.id);
    return macDesktop ? (
      <>
        {other && <Inspect area="memory" id={row.id} second={other} />}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Pin"
          title={pins.ids.has(row.id) ? "Unpin" : "Pin"}
          aria-pressed={pins.ids.has(row.id)}
          onClick={() => pins.toggle(row.id)}
        >
          {pins.ids.has(row.id) ? <PinOffIcon aria-hidden /> : <PinIcon aria-hidden />}
        </Button>
      </>
    ) : null;
  }
  const next = (length: number) =>
    length > limit ? (
      <button
        type="button"
        className="bt-action"
        onClick={() => setMore({ key, count: limit + 60 })}
      >
        Show more · {length - limit} remaining
      </button>
    ) : null;
  return {
    counts: stats.counts,
    kept: kept.slice(0, limit),
    episodes: episodes.slice(0, limit),
    tools,
    actions,
    moreFacts: next(kept.length),
    moreEpisodes: next(episodes.length),
    reset,
    term,
    oldest: order === "Oldest",
  };
}
