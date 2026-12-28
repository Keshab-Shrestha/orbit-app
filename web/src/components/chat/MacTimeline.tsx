import { History } from "lucide-react";
import { use, useEffect, useState } from "react";
import { scopedThreadKey } from "@orbit/client-runtime/environment";
import { BackgroundThreadContext } from "./backgroundThread";
import { chatNavigation, type ChatPoint } from "./chatNavigation";
import { environmentThreadDetails } from "../../state/threads";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { toastManager } from "../ui/toast";
import * as DateTime from "effect/DateTime";
import type { ScopedThreadRef } from "@orbit/contracts";

import { useVoiceActions } from "../../orbit/voice/voiceActions";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

const labels = new Map<string, string>([
  ["command_execution", "Command"],
  ["web_search", "Web search"],
  ["file_change", "File change"],
  ["file_search", "File search"],
  ["checkpoint", "Checkpoint"],
  ["dynamic_tool", "Tool"],
  ["approval_request", "Approval"],
  ["user_input_request", "Question"],
]);

export function MacTimeline({ thread }: { thread: ScopedThreadRef }) {
  const key = scopedThreadKey(thread);
  const background = use(BackgroundThreadContext);
  const [points, setPoints] = useState<ChatPoint[]>([]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("Operations");
  const [limit, setLimit] = useState(30);
  const [open, setOpen] = useState(false);
  const recent = () =>
    appAtomRegistry
      .get(environmentThreadDetails.visibleTurnItemsAtom(thread))
      .flatMap(({ item, visibility }) => {
        const label = labels.get(item.type);
        if (!label || visibility !== "local") return [];
        const failed =
          item.status === "failed" ||
          (item.type === "command_execution" && (item.outputIndicatesFailure || !!item.exitCode));
        const elapsed = item.startedAt
          ? Math.max(
              0,
              Math.round(
                (DateTime.toEpochMillis(item.updatedAt) - DateTime.toEpochMillis(item.startedAt)) / 1000,
              ),
            )
          : null;
        const answered = item.type === "user_input_request" && item.questionAnswer !== undefined;
        return [
          {
            id: item.id,
            label,
            failed,
            state: failed ? "failed" : answered && item.status === "completed" ? "Answered" : item.status,
            elapsed: elapsed === null ? "" : elapsed < 1 ? "<1s" : elapsed + "s",
            decision: item.type === "user_input_request" || item.type === "approval_request",
            time: DateTime.formatIso(item.updatedAt),
          },
        ];
      })
      .sort((a, b) => b.time.localeCompare(a.time))
      .slice(0, 100);
  const [events, setEvents] = useState<ReturnType<typeof recent>>([]);
  const show = (next: boolean, category = "Operations") => {
    if (next) {
      setEvents(recent());
      setPoints(chatNavigation.get(key)?.points() ?? []);
      setQuery("");
      setFilter(category);
      setLimit(30);
    } else {
      setPoints([]);
      setEvents([]);
    }
    setOpen(next);
  };
  useEffect(() => {
    if (!open) return;
    let frame = 0;
    const off = appAtomRegistry.subscribe(environmentThreadDetails.visibleTurnItemsAtom(thread), () => {
      if (!frame)
        frame = window.setTimeout(() => {
          frame = 0;
          setEvents(recent());
          setPoints(chatNavigation.get(key)?.points() ?? []);
        }, 400);
    });
    return () => {
      off();
      window.clearTimeout(frame);
    };
  }, [open, key]);
  const jump = (id?: string) => {
    const nav = chatNavigation.get(key);
    if (!(id ? nav?.jump(id) : nav?.back())) {
      const title = "That position is no longer loaded.";
      toastManager.add({ title });
      return title;
    }
    show(false);
    return id ? "Jumped to message." : "Returned to reading position.";
  };
  useEffect(() => {
    if (background) return;
    const shortcut = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest(".xterm,[data-terminal-id],.cm-editor")) return;
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        !e.metaKey ||
        !e.altKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.code !== "KeyJ" ||
        document.querySelector('[aria-modal="true"],[role="menu"]')
      )
        return;
      e.preventDefault();
      show(!open, "All");
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [key, background, open]);
  const describe = (event: (typeof events)[number]) =>
    event.label +
    " " +
    event.state +
    (event.elapsed ? " · " + event.elapsed : "") +
    " at " +
    new Date(event.time).toLocaleTimeString();
  useVoiceActions([
    {
      phrases: ["read decision receipts", "read recent decisions"],
      run: () =>
        recent()
          .filter((e) => e.decision)
          .slice(0, 5)
          .map(describe)
          .join(". ") || "No recent decisions in this chat.",
    },
    {
      phrases: ["show chat timeline", "read chat timeline"],
      run: () => {
        const events = recent();
        show(true);
        if (!events.length) return "No reported operations in this chat.";
        return events.slice(0, 4).map(describe).join(". ");
      },
    },
    {
      phrases: ["read the last error", "read last error"],
      run: () => {
        const error = recent().find((e) => e.failed);
        if (!error) return "No failure in the recent chat operations.";
        show(true);
        return describe(error);
      },
    },
    {
      phrases: ["show chat milestones", "open chat milestones"],
      run: () => {
        show(true, "All");
        return "Chat milestones";
      },
    },
    { phrases: ["return to reading position", "go back to my place"], run: () => jump() },
    ...["Decision", "Result", "Checkpoint", "Request"].map((kind) => ({
      phrases: ["jump to last " + kind.toLowerCase(), "go to the last " + kind.toLowerCase()],
      run: () => {
        const point = chatNavigation
          .get(key)
          ?.points()
          .find((p) => p.kind === kind);
        return point ? jump(point.id) : "No matching message in loaded history.";
      },
    })),
    ...(open
      ? [
          {
            phrases: ["close chat timeline"],
            run: () => {
              show(false);
              return "Timeline closed";
            },
          },
        ]
      : []),
  ]);
  const nav = chatNavigation.get(key);
  const words = query.toLowerCase().trim().split(/\s+/);
  const matches = points.filter((p) => (filter === "All" || filter === p.kind) &&
    words.every(word => (p.kind + " " + p.label).toLowerCase().includes(word)));
  const operations = events.filter(e => words.every(word => describe(e).toLowerCase().includes(word)));
  return (
    <Popover open={open} onOpenChange={(next) => show(next)}>
      <PopoverTrigger
        aria-label="Show chat timeline"
        title="Chat timeline and milestones (⌘⌥J)"
        aria-keyshortcuts="Meta+Alt+J"
        className="rounded p-1.5 text-muted-foreground hover:bg-muted"
      >
        <History className="size-4" />
      </PopoverTrigger>
      <PopoverPopup width="md" side="bottom" align="end" aria-label="Chat timeline">
        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
          <label>
            Jump to{" "}
            <select
              value={filter}
              className="rounded border bg-background p-1 text-foreground"
              onChange={(e) => {
                setFilter(e.target.value);
                setLimit(30);
              }}
            >
              {["Operations", "All", ...new Set(points.map((p) => p.kind))].map((k) => (
                <option value={k} key={k}>
                  {k === "All" ? "All milestones" : k}
                </option>
              ))}
            </select>
          </label>
          {nav?.canReturn() && (
            <button type="button" className="underline" onClick={() => jump()}>
              Back to my place
            </button>
          )}
          {nav?.expanded && (
            <button
              type="button"
              className="underline"
              onClick={() => {
                nav.collapse();
                show(false);
              }}
            >
              Collapse tool groups
            </button>
          )}
        </div>
        <input aria-label="Search chat milestones" type="search" placeholder="Search milestones and decisions…"
          className="mb-2 w-full rounded-md border border-border bg-transparent px-2 py-1.5 text-xs"
          value={query} onChange={event => {
            setQuery(event.currentTarget.value);
            if (filter === "Operations") setFilter("All");
            setLimit(30);
          }} />
        {filter !== "Operations" ? (
          <div className="max-h-[50vh] divide-y overflow-auto text-xs">
            {!matches.length && <p>No milestones in loaded history.</p>}
            {matches.slice(0, limit).map((p) => (
              <button
                className="block w-full rounded px-1 py-2 text-left hover:bg-muted"
                type="button"
                key={p.kind + p.id}
                onClick={() => jump(p.id)}
              >
                <span className="text-muted-foreground">
                  {p.kind} · {p.time ? new Date(p.time).toLocaleString() : "Time unavailable"}
                </span>
                <span className="block truncate">{p.label}</span>
              </button>
            ))}
            {matches.length > limit && (
              <button type="button" className="py-1 underline" onClick={() => setLimit((n) => n + 30)}>
                Earlier milestones
              </button>
            )}
          </div>
        ) : (
          <>
            <h3 className="mb-2 text-sm font-medium">Recent chat operations</h3>
            {!operations.length && <p className="text-xs">No matching operations.</p>}
            <ol className="max-h-[50vh] divide-y overflow-auto text-xs">
              {operations.map((e) => (
                <li key={e.id} className="flex gap-2 py-2">
                  <time className="tabular-nums text-muted-foreground" dateTime={e.time}>
                    {new Date(e.time).toLocaleTimeString()}
                  </time>
                  <span>{e.label}</span>
                  <span className="text-muted-foreground">{e.elapsed}</span>
                  <span className={e.failed ? "ml-auto text-destructive" : "ml-auto"}>{e.state}</span>
                </li>
              ))}
            </ol>
          </>
        )}
      </PopoverPopup>
    </Popover>
  );
}
