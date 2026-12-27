import { useCallback, useEffect, useSyncExternalStore, useState, useRef } from "react";
import { Link } from "@tanstack/react-router";
import { Columns2, PanelRightClose, PanelRightOpen, Pin, Rows2, X } from "lucide-react";
import { macDesktop } from "../../lib/macDefaults";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useOrbitQuery, type OrbitApi, type OrbitArea } from "../api";
import { SuggestionOrigin } from "../knowledge/SuggestionOrigin";

export type ReviewItem = {
  area: Extract<
    OrbitArea,
    "tasks" | "agents" | "memory" | "brain" | "skills" | "plugins" | "apps" | "workflows"
  >;
  id: string;
};
const labels = {
  tasks: "Task",
  agents: "Agent",
  memory: "Memory",
  brain: "Note",
  skills: "Skill",
  plugins: "Plugin",
  apps: "Artifact",
  workflows: "Workflow",
};
const key = (item: ReviewItem) => JSON.stringify([item.area, item.id]);
type State = { items: ReviewItem[]; folded: boolean; wide: boolean; anchor: string; focus: string };
const empty: State = { items: [], folded: false, wide: false, anchor: "", focus: "" };
const sessions = new Map<string, State>();
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function useReview() {
  const environment = usePrimaryEnvironmentId();
  const get = () => (environment ? (sessions.get(environment) ?? empty) : empty);
  const state = useSyncExternalStore(subscribe, get, () => empty);
  function update(patch: Partial<State>) {
    if (!environment) return;
    sessions.set(environment, { ...get(), ...patch });
    for (const fn of listeners) fn();
  }
  function open(...items: ReviewItem[]) {
    const current = get();
    const all = new Map([...current.items, ...items].map((item) => [key(item), item]));
    const anchor = items.length > 1 ? key(items[0]!) : current.anchor;
    update({
      items: [...all.values()],
      folded: false,
      anchor,
      focus: key(items.at(-1)!),
      wide: items.length > 1 || current.wide,
    });
  }
  return { environment, state, update, open };
}
export function Inspect({
  area,
  id,
  second,
  compact = false,
}: {
  area: ReviewItem["area"];
  id: string;
  second?: string;
  compact?: boolean;
}) {
  const { state, open, environment } = useReview();
  if (!macDesktop || !environment) return null;
  const active = state.items.some((row) => row.area === area && row.id === id);
  const text = second ? "Compare" : active ? "In panel" : "Side panel";
  const item = { area, id };
  return (
    <button
      className="bt-action"
      type="button"
      title={text}
      aria-label={text + " · " + labels[area]}
      onClick={() => (second ? open(item, { area, id: second }) : open(item))}
    >
      <PanelRightOpen size={14} />
      {!compact && text}
    </button>
  );
}
function shareRead<T>(load: (api: OrbitApi) => Promise<T>) {
  const batch = new WeakMap<OrbitApi, Promise<T>>();
  return (api: OrbitApi) => {
    const pending = batch.get(api);
    if (pending) return pending;
    const result = load(api);
    batch.set(api, result);
    queueMicrotask(() => batch.delete(api));
    return result;
  };
}
const listMemory = shareRead((a) => a.memory.list());
const listNotes = shareRead((a) => a.brain.graph());
const listSkills = shareRead((a) => a.skills.list());
const listApps = shareRead((a) => a.apps.list());
const listPlugins = shareRead((a) => a.plugins.list());
const listAgents = shareRead((a) => a.agents.list());
const listTasks = shareRead((a) => a.tasks.list());
const listFlows = shareRead((a) => a.workflows.list());
async function read(api: OrbitApi, { area, id }: ReviewItem) {
  switch (area) {
    case "memory": {
      const row = (await listMemory(api)).find((s) => s.id === id);
      return (
        row && {
          title: row.kind,
          meta: new Date(row.createdAt).toLocaleString() + " · " + row.source,
          body: row.text,
          origin: row.sourceRef,
        }
      );
    }
    case "brain": {
      const row = (await listNotes(api)).nodes.find((n) => n.id === id);
      return (
        row && {
          title: row.title,
          meta: row.kind + " · " + new Date(row.updatedAt).toLocaleString(),
          body: row.body,
        }
      );
    }
    case "skills": {
      const row = (await listSkills(api)).find((s) => s.id === id && !s.archived);
      return (
        row && {
          title: row.name,
          meta:
            (row.readOnly ? "Read only" : row.source) + " · " + row.agentIds.length + " assigned",
          body: [row.description, row.body].join("\n\n"),
          origin: row.sourceRef,
        }
      );
    }
    case "apps": {
      const row = (await listApps(api)).find((s) => s.id === id);
      return (
        row && {
          title: row.name,
          meta: row.kind + " · v" + row.version + " · " + new Date(row.updatedAt).toLocaleString(),
          body: row.description + "\n\n" + (row.canAsk ? "Can ask Orbit" : "No Orbit questions"),
        }
      );
    }
    case "plugins": {
      const row = (await listPlugins(api)).find((s) => s.id === id);
      return (
        row && {
          title: row.name,
          meta: [
            row.kind,
            row.enabled ? "Enabled" : "Off",
            row.trusted ? "Trusted" : "Ask first",
            row.status,
          ].join(" · "),
          body:
            row.agentIds.length +
            " assigned · " +
            row.tools.length +
            " tools\n\n" +
            row.tools.join("\n"),
        }
      );
    }
    case "agents": {
      const row = (await listAgents(api)).find((s) => s.id === id);
      return (
        row && {
          title: row.name,
          meta: [row.role, row.model ?? "Default model", row.status].join(" · "),
          body:
            row.skillIds.length +
            " skills · " +
            row.folderGrants.length +
            " folder grants\n\n" +
            row.soul,
        }
      );
    }
    case "tasks": {
      const row = (await listTasks(api)).find((s) => s.id === id);
      return (
        row && {
          title: row.title,
          meta: row.state + " · " + new Date(row.updatedAt).toLocaleString(),
          body: row.detail,
        }
      );
    }
    case "workflows": {
      const row = (await listFlows(api)).find((s) => s.id === id);
      return (
        row && {
          title: row.name,
          meta: [
            row.trigger.kind,
            row.enabled ? "Enabled" : "Off",
            row.steps.length + " steps",
          ].join(" · "),
          body: row.steps.map((s, i) => i + 1 + ". " + s.prompt).join("\n\n"),
        }
      );
    }
  }
}
function RecordView({
  item,
  identify,
}: {
  item: ReviewItem;
  identify: (id: string, title: string) => void;
}) {
  const { area, id } = item;
  const load = useCallback((api: OrbitApi) => read(api, { area, id }), [area, id]);
  const result = useOrbitQuery([area], load);
  const entry = result.data;
  const title = entry?.title;
  useEffect(() => {
    if (title) identify(key({ area, id }), title);
  }, [title, area, id, identify]);
  const [filter, set] = useState("");
  const [copied, mark] = useState("");
  useEffect(() => {
    mark("");
  }, [entry?.body]);
  if (!entry)
    return (
      <p className="p-3 text-xs">
        {result.status === "loading"
          ? "Loading…"
          : result.error
            ? "Could not load this item."
            : "Item unavailable."}{" "}
        <button type="button" className="underline" onClick={result.reload}>
          Refresh
        </button>
      </p>
    );
  const lines = filter.trim()
    ? entry.body
        .split("\n")
        .filter((l) => l.toLowerCase().includes(filter.trim().toLowerCase()))
        .join("\n")
    : entry.body;
  return (
    <article className="flex min-h-0 min-w-0 flex-col gap-2 overflow-auto p-3 text-xs">
      <div className="bt-toolbar">
        <strong className="min-w-0 break-words text-sm capitalize">{entry.title}</strong>
        <button className="bt-action" type="button" onClick={result.reload}>
          Refresh
        </button>
      </div>
      <span className="break-words text-muted-foreground">{entry.meta}</span>
      {"origin" in entry && entry.origin && <SuggestionOrigin source={entry.origin} />}
      <div className="flex flex-wrap gap-2">
        {area === "workflows" && (
          <Link
            className="underline"
            to="/orbit/automations"
            search={{ tab: "workflows", automation: id }}
          >
            Open workflow
          </Link>
        )}
        {area === "tasks" && (
          <Link className="underline" to="/orbit/work" search={{ tab: "board" }} hash={id}>
            Board
          </Link>
        )}
        {area === "brain" && (
          <Link
            className="underline"
            to="/orbit/memory"
            search={{ tab: "brain" }}
            hash={"note-" + id}
          >
            Open graph
          </Link>
        )}
        {area === "memory" && (
          <Link className="underline" to="/orbit/memory" search={{ tab: "facts" }}>
            Facts
          </Link>
        )}
        {area === "agents" && (
          <Link className="underline" to="/orbit/agents">
            Agents
          </Link>
        )}
        {(area === "skills" || area === "apps" || area === "plugins") && (
          <Link
            className="underline"
            to="/orbit/library"
            search={{ tab: area === "apps" ? "artifacts" : area, item: id }}
          >
            Open in Library
          </Link>
        )}
        {entry.body && (
          <button
            type="button"
            className="underline"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(entry.body);
                mark("Copied");
              } catch {
                mark("Copy unavailable");
              }
            }}
          >
            {copied || "Copy full text"}
          </button>
        )}
      </div>
      {entry.body.length > 280 && (
        <input
          type="search"
          aria-label={"Find in " + entry.title}
          placeholder="Find lines…"
          className="w-full rounded border p-2"
          value={filter}
          onChange={(e) => set(e.target.value)}
        />
      )}
      <div className="whitespace-pre-wrap break-words leading-relaxed [overflow-wrap:anywhere]">
        {lines || (filter ? "No matching lines" : "No details recorded")}
      </div>
    </article>
  );
}
export function ReviewPanel() {
  const { state, update, open, environment } = useReview();
  const [names, setNames] = useState<Map<string, string>>(() => new Map());
  const identify = useCallback(
    (id: string, title: string) => {
      setNames((old) => {
        const k = environment + id;
        if (old.get(k) === title) return old;
        const next = new Map(old);
        next.set(k, title.slice(0, 64));
        if (next.size > 80) next.delete(next.keys().next().value!);
        return next;
      });
    },
    [environment],
  );
  const { items, folded, wide, anchor } = state;
  const [width, setWidth] = useState(() => {
    try {
      return Math.min(
        800,
        Math.max(300, Number(localStorage.getItem("orbit.review.width")) || 390),
      );
    } catch {
      return 390;
    }
  });
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!folded) selected.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [folded, state.focus]);
  const first = items.find((i) => key(i) === anchor);
  const current =
    items.find((i) => key(i) === state.focus && key(i) !== anchor) ??
    items.findLast((i) => key(i) !== anchor);
  if (!items.length) return null;
  if (folded)
    return (
      <button
        type="button"
        className="bt-review-fold bt-action"
        onClick={() => update({ folded: false })}
      >
        <PanelRightOpen size={14} />
        Review · {items.length}
      </button>
    );
  return (
    <aside
      className="bt-review"
      aria-label="Review panel"
      style={{ width: wide ? "64%" : width }}
      onKeyDown={(e) => {
        if (
          e.key === "Escape" &&
          !e.defaultPrevented &&
          (e.target as HTMLElement).tagName !== "INPUT"
        ) {
          e.stopPropagation();
          update({ folded: true });
        }
      }}
    >
      <div className="bt-toolbar p-2">
        <strong>Review</strong>
        <button
          type="button"
          className="bt-action"
          aria-label="Expand review"
          aria-pressed={wide}
          onClick={() => update({ wide: !wide })}
        >
          <Columns2 size={14} />
        </button>
        {!wide && (
          <input
            type="range"
            aria-label="Review panel width"
            min="300"
            max="800"
            step="10"
            className="w-20"
            value={width}
            onChange={(e) => {
              setWidth(+e.target.value);
              try {
                localStorage.setItem("orbit.review.width", e.target.value);
              } catch {}
            }}
          />
        )}
        <button
          className="bt-action"
          aria-label="Collapse review"
          type="button"
          onClick={() => update({ folded: true })}
        >
          <PanelRightClose size={14} />
        </button>
        <button
          className="bt-action"
          aria-label="Close all review tabs"
          type="button"
          onClick={() => update(empty)}
        >
          <X size={14} />
        </button>
      </div>
      <div className="flex shrink-0 gap-1 overflow-x-auto px-2 pb-2">
        {items.map((item, i) => (
          <div className="flex shrink-0 items-center rounded-lg border" key={key(item)}>
            <button
              type="button"
              ref={current === item ? selected : undefined}
              aria-pressed={current === item || first === item}
              className="bt-action"
              title={item.id}
              onClick={() =>
                first === item ? update({ anchor: "", focus: key(item) }) : open(item)
              }
            >
              {first === item && <Pin size={11} />}
              <span className="max-w-32 truncate">
                {labels[item.area]} {i + 1}
                {names.get(environment + key(item)) && item.area !== "memory"
                  ? " · " + names.get(environment + key(item))
                  : ""}
              </span>
            </button>
            <button
              type="button"
              className="p-1"
              aria-label={"Close " + labels[item.area] + " " + (i + 1)}
              onClick={() =>
                update(
                  items.length === 1
                    ? empty
                    : {
                        items: items.filter((v) => v !== item),
                        anchor: first === item ? "" : anchor,
                      },
                )
              }
            >
              <X size={12} />
            </button>
          </div>
        ))}
      </div>
      <button
        className="bt-action mx-2 self-start"
        type="button"
        aria-pressed={!!first}
        onClick={() => update({ anchor: first ? "" : key(current!), wide: !first })}
      >
        {first ? <Rows2 size={13} /> : <Pin size={13} />}
        {first ? "Stop comparing" : "Pin for comparison"}
      </button>
      <div className="bt-review-items" data-split={!!first}>
        {first && <RecordView key={environment + key(first)} identify={identify} item={first} />}
        {current ? (
          <RecordView key={environment + key(current)} identify={identify} item={current} />
        ) : (
          <p className="p-4 text-xs text-muted-foreground">
            Open another item in the side panel to compare.
          </p>
        )}
      </div>
    </aside>
  );
}
