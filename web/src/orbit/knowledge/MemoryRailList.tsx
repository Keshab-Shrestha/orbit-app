import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import {
  ArrowDownWideNarrow,
  ArrowUpWideNarrow,
  Pin,
  PinOff,
  FileText,
  Lightbulb,
  NotebookPen,
  Search,
  Unlink,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";

import { RailGroup, RailPane, RailRow } from "../nav/RailPane";
import {
  KIND_LABEL,
  searchNodes,
  snippetOf,
  type GraphKind,
  type GraphModel,
  type GraphNode,
} from "./brainModel";
import { TextInput } from "./controls";

const KINDS: ReadonlyArray<GraphKind> = ["note", "fact", "source", "ghost"];
const FILTER_LABEL = { note: "Notes", fact: "Facts", source: "Files", ghost: "Missing" };
const ICON = { note: NotebookPen, fact: Lightbulb, source: FileText, ghost: Unlink };
const PAGE = 100;
const memoryPins = Schema.Array(Schema.String);
const emptyPins: readonly string[] = [];

function updated(node: GraphNode) {
  return Date.parse(node.updatedAt ?? "") || 0;
}

function groupNotes(nodes: readonly GraphNode[], searching: boolean, pins: ReadonlySet<string>) {
  const day = new Date();
  const today = day.setHours(0, 0, 0, 0);
  const yesterday = day.setDate(day.getDate() - 1);
  const week = day.setDate(day.getDate() - 5);
  const groups = new Map<string, GraphNode[]>();
  for (const node of nodes) {
    const time = updated(node);
    const label = searching
      ? "Matches"
      : pins.has(node.id)
        ? "Pinned"
        : time >= today
          ? "Today"
          : time >= yesterday
            ? "Yesterday"
            : time >= week
              ? "Past 7 days"
              : time
                ? "Older"
                : "Undated";
    const group = groups.get(label);
    if (group) group.push(node);
    else groups.set(label, [node]);
  }
  return [...groups];
}

export function useMemoryBrowser(
  model: GraphModel | null,
  hidden: ReadonlySet<GraphKind>,
  filtered: ReadonlySet<string> | null,
  term: string,
) {
  const [limit, setLimit] = useState(PAGE);
  const search = term.trim();
  const [pinned, setPinned] = useLocalStorage("orbit.sidebar.memoryPins", emptyPins, memoryPins);
  const [oldest, setOldest] = useLocalStorage("orbit.sidebar.memoryOldest", false, Schema.Boolean);
  const pins = new Set(pinned);
  const togglePin = (id: string) =>
    setPinned((previous) =>
      previous.includes(id) ? previous.filter((key) => key !== id) : [...previous, id],
    );
  const found = useMemo(() => {
    if (!model) return [];
    const visible = model.nodes.filter((node) => !hidden.has(node.kind) && !filtered?.has(node.id));
    if (search) return searchNodes(visible, search, visible.length);
    const keys = new Set(pinned);
    return visible.sort(
      (a, b) =>
        Number(keys.has(b.id)) - Number(keys.has(a.id)) ||
        (oldest ? -1 : 1) * (updated(b) - updated(a)),
    );
  }, [model, hidden, filtered, search, pinned, oldest]);
  const hits = found.slice(0, limit);
  return { hits, total: found.length, pins, togglePin, limit, setLimit, oldest, setOldest };
}

export function MemoryRailList({
  browser,
  counts,
  hidden,
  selectedId,
  onHidden,
  onSelect,
  term,
  onSearch,
  inline,
}: {
  readonly browser: ReturnType<typeof useMemoryBrowser>;
  readonly counts: Readonly<Record<GraphKind, number>>;
  readonly hidden: ReadonlySet<GraphKind>;
  readonly selectedId: string | null;
  readonly onHidden: (hidden: Set<GraphKind>) => void;
  readonly onSelect: (id: string) => void;
  readonly term: string;
  readonly onSearch: (value: string) => void;
  readonly inline?:
    | {
        highlight: number;
        onHighlight: (index: number) => void;
        fallbackId?: string | undefined;
        folder: (id: string | undefined) => string;
        reset: () => void;
        filtered: boolean;
      }
    | undefined;
}) {
  const { hits, total, pins, togglePin, limit, setLimit, oldest, setOldest } = browser;
  const search = term.trim();
  const kinds = KINDS.filter((kind) => counts[kind] > 0);
  const activeHit = Math.min(inline?.highlight ?? -1, hits.length - 1);
  const indexes = new Map(hits.map((node, index) => [node.id, index]));
  const change = (value: string) => {
    onSearch(value);
    setLimit(PAGE);
  };
  const groups = groupNotes(hits, !!search, pins);
  const content = (
    <>
      <div className="memory-query">
        <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <TextInput
          type="search"
          aria-label={inline ? "Search memory by title or content" : "Find a note"}
          placeholder={inline ? "Search titles and contents…" : "Search memory"}
          value={term}
          {...(inline
            ? {
                role: "combobox",
                "aria-expanded": true,
                "aria-controls": "brain-hits",
                "aria-autocomplete": "list" as const,
                "aria-activedescendant": activeHit >= 0 ? "memory-hit-" + activeHit : undefined,
              }
            : {})}
          onChange={(event) => change(event.target.value)}
          onKeyDown={(event) => {
            if (!inline || event.nativeEvent.isComposing) return;
            if (hits.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              event.preventDefault();
              const next =
                (activeHit + (event.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length;
              inline.onHighlight(next);
              document.getElementById("memory-hit-" + next)?.scrollIntoView({ block: "nearest" });
            } else if (event.key === "Enter") {
              const id = hits[activeHit]?.id ?? inline.fallbackId;
              if (id) {
                event.preventDefault();
                onSelect(id);
              }
            } else if (event.key === "Escape" && term) {
              event.preventDefault();
              change("");
            }
          }}
        />
        {term && (
          <button
            type="button"
            aria-label="Clear search"
            className="rounded p-1 hover:bg-muted"
            onClick={(event) => {
              change("");
              event.currentTarget.parentElement?.querySelector("input")?.focus();
            }}
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
      <div
        role="group"
        aria-label="Kinds on the map"
        className="memory-kinds flex shrink-0 flex-wrap items-center gap-1"
      >
        <button
          type="button"
          className="rounded-md px-2 py-1 text-xs text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground hover:bg-muted"
          aria-pressed={hidden.size === 0}
          onClick={() => {
            onHidden(new Set());
            setLimit(PAGE);
          }}
        >
          All
        </button>
        {kinds.map((kind) => {
          const Icon = ICON[kind];
          return (
            <button
              key={kind}
              title={kind === "ghost" ? "Links to notes that haven’t been written yet" : undefined}
              type="button"
              aria-pressed={(!inline || hidden.size > 0) && !hidden.has(kind)}
              className="flex items-center gap-1.5 rounded-md border border-border/60 px-2 py-1 text-xs text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground hover:bg-muted"
              onClick={() => {
                if (inline) {
                  const selected =
                    !hidden.has(kind) &&
                    KINDS.every((value) => value === kind || !counts[value] || hidden.has(value));
                  onHidden(
                    new Set(
                      selected ? [] : KINDS.filter((value) => value !== kind && counts[value] > 0),
                    ),
                  );
                } else {
                  const next = new Set(hidden);
                  if (!next.delete(kind)) next.add(kind);
                  onHidden(next);
                }
                setLimit(PAGE);
              }}
            >
              {(!inline || kinds.length < 4) && <Icon aria-hidden className="size-3.5" />}
              {inline ? FILTER_LABEL[kind] : KIND_LABEL[kind]}{" "}
              <span className="tabular-nums text-muted-foreground">{counts[kind]}</span>
            </button>
          );
        })}
        {inline?.filtered && (
          <button type="button" className="rounded px-2 text-xs underline" onClick={inline.reset}>
            Reset map
          </button>
        )}
        {!search && (
          <button
            type="button"
            title={oldest ? "Show newest first" : "Show oldest first"}
            aria-label={oldest ? "Show newest first" : "Show oldest first"}
            className="ms-auto rounded-md px-2 hover:bg-muted"
            onClick={() => {
              setOldest(!oldest);
              setLimit(PAGE);
            }}
          >
            {oldest ? (
              <ArrowUpWideNarrow className="size-4" />
            ) : (
              <ArrowDownWideNarrow className="size-4" />
            )}
          </button>
        )}
      </div>
      <div
        key={String(oldest) + search + JSON.stringify([...hidden])}
        className="orbit-memory-results"
        role={inline ? "listbox" : undefined}
        aria-label={inline ? "Matching memories" : undefined}
        id={inline ? "brain-hits" : undefined}
      >
        {groups.map(([label, nodes]) => (
          <RailGroup key={label} label={inline && search ? label + " · " + total : label}>
            {nodes.map((node) => {
              const index = indexes.get(node.id);
              const Icon = ICON[node.kind];
              const kept = pins.has(node.id);
              const PinIcon = kept ? PinOff : Pin;
              return (
                <div key={node.id} className="orbit-memory-item">
                  <div
                    className="flex min-w-0 flex-1"
                    role={inline ? "option" : undefined}
                    id={inline ? "memory-hit-" + index : undefined}
                    aria-selected={inline ? index === activeHit : undefined}
                  >
                    <RailRow
                      active={node.id === selectedId}
                      title={node.title}
                      icon={<Icon aria-hidden />}
                      onClick={() => onSelect(node.id)}
                    >
                      <span className="sr-only">{KIND_LABEL[node.kind]} · </span>
                      {inline ? <span className="block truncate">{node.title}</span> : node.title}
                      {inline &&
                        (node.kind === "source" ||
                          (search && !node.title.toLowerCase().includes(search.toLowerCase()))) && (
                          <span className="block truncate text-xs text-muted-foreground">
                            {node.kind === "source" &&
                              inline.folder(node.sourceId) +
                                " / " +
                                (node.path ?? node.title) +
                                " · "}
                            {snippetOf(node.body, search)}
                          </span>
                        )}
                    </RailRow>
                  </div>
                  {node.kind !== "ghost" && (
                    <button
                      type="button"
                      title={kept ? "Unpin" : "Pin"}
                      aria-label={(kept ? "Unpin " : "Pin ") + node.title}
                      aria-pressed={kept}
                      onClick={() => togglePin(node.id)}
                    >
                      <PinIcon aria-hidden className="size-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </RailGroup>
        ))}
        {total === 0 && (
          <p role="status" className="px-2.5 py-2 text-xs text-muted-foreground">
            {Object.values(counts).some(Boolean) ? "No matching memories." : "No notes yet."}
          </p>
        )}
        {total > limit && (
          <RailRow onClick={() => setLimit(limit + PAGE)}>Show more · {total - limit}</RailRow>
        )}
      </div>
    </>
  );
  return inline ? (
    <div className="memory-browser">{content}</div>
  ) : (
    <RailPane fallback={null}>{content}</RailPane>
  );
}
