import { activeDialog } from "../../orbit/voice/voiceDialog";
import { hasUnseenCompletion, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { useUiStateStore } from "../../uiStateStore";
import { useLayoutEffect, useState, useRef, useContext } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@orbit/contracts";
import { scopedThreadKey as key } from "@orbit/client-runtime/environment";
import { useHiddenThreadKeys, useProjects, useQuietThreadShells } from "../../state/entities";
import { useVoiceActions, useVoiceTarget } from "../../orbit/voice/voiceActions";
import { cancelPendingConfirmation } from "../../orbit/voice/confirmation";
import { BackgroundThreadContext } from "./backgroundThread";
import { Pin, PinOff, X, ChevronLeft, ChevronRight, Undo2 } from "lucide-react";

type Tab = { id: string; pinned: boolean };
type State = { tabs: Tab[]; active: string; closed?: Tab | undefined; closedIndex?: number };
const empty: State = { tabs: [], active: "" };
const storage = () => {
  const native = window as Window & {
    __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label: string } } };
  };
  return (
    "orbit:chat-tabs:1:" + (native.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? "main")
  );
};
function read(): State {
  try {
    const value = JSON.parse(localStorage.getItem(storage()) ?? "null");
    if (
      typeof value?.active === "string" &&
      Array.isArray(value.tabs) &&
      value.tabs.every((t: Tab) => typeof t?.id === "string" && typeof t.pinned === "boolean")
    )
      return value;
  } catch {}
  return empty;
}
let extra = "";
export function newMacTab(ref: ScopedThreadRef) {
  extra = key(ref);
}
function save(s: State) {
  try {
    localStorage.setItem(storage(), JSON.stringify(s));
  } catch {}
}

export function MacChatTabs({ thread }: { thread: ScopedThreadRef }) {
  const background = useContext(BackgroundThreadContext);
  const navigate = useNavigate();
  const current = key(thread);
  const [state, setState] = useState(read);
  const bar = useRef<HTMLElement>(null);
  const shells = useQuietThreadShells(),
    hidden = useHiddenThreadKeys(),
    projects = useProjects();
  const index = new Map(
    shells
      .filter((t) => !t.deletedAt && !t.archivedAt)
      .map((t) => [key({ environmentId: t.environmentId, threadId: t.id }), t] as const),
  );
  function commit(next: State) {
    save(next);
    setState(next);
  }
  useLayoutEffect(() => {
    if (background) return;
    const old = read();
    const add = extra === current;
    extra = "";
    const tabs = old.tabs.slice();
    if (!tabs.some((t) => t.id === current)) {
      const slot = add ? -1 : tabs.findIndex((t) => t.id === old.active && !t.pinned);
      const tab = { id: current, pinned: false };
      if (slot < 0) tabs.push(tab);
      else tabs[slot] = tab;
    }
    commit({ ...old, tabs, active: current });
    cancelPendingConfirmation();
  }, [current, background]);
  const tabs = state.tabs.filter((t) => index.has(t.id) && !hidden.has(t.id));
  const visits = useUiStateStore((s) => s.threadLastVisitedAtById);
  const unread = tabs.filter((t) => {
    const item = index.get(t.id)!;
    return hasUnseenCompletion({
      ...item,
      lastVisitedAt: resolveThreadLastVisitedAt(item.lastVisitedAt, visits[t.id]),
    });
  });
  const pos = tabs.findIndex((t) => t.id === current);
  const active = tabs[pos];
  const closed = state.closed;
  function label(t: Tab) {
    const item = index.get(t.id)!;
    const project = projects.find(
      (p) => p.environmentId === item.environmentId && p.id === item.projectId,
    );
    return (project?.title ?? "Workspace") + " · " + item.title;
  }
  function go(t: Tab) {
    const item = index.get(t.id);
    if (!item || hidden.has(t.id)) return "Chat unavailable";
    cancelPendingConfirmation();
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: item.environmentId, threadId: item.id },
    });
    return label(t);
  }
  function pin() {
    if (!active) return "Chat unavailable";
    commit({
      ...state,
      tabs: state.tabs.map((t) => (t.id === current ? { ...t, pinned: !t.pinned } : t)),
    });
    return active.pinned ? "Tab unpinned" : "Tab pinned";
  }
  function move(dir: number) {
    const other = tabs[pos + dir];
    if (!active || !other) return "No adjacent tab";
    commit({
      ...state,
      tabs: state.tabs.map((t) => (t === active ? other : t === other ? active : t)),
    });
    return "Moved tab to position " + (pos + dir + 1);
  }
  function close() {
    const next = tabs[pos + 1] ?? tabs[pos - 1];
    if (!active || !next) return "Keep one chat open";
    commit({
      tabs: state.tabs.filter((t) => t !== active),
      active: next.id,
      closed: active,
      closedIndex: state.tabs.indexOf(active),
    });
    go(next);
    return "Tab closed. Work continues.";
  }
  function reopen() {
    if (!closed || !index.has(closed.id) || hidden.has(closed.id)) return "No closed tab available";
    const restored = state.tabs.slice();
    if (!restored.some((t) => t.id === closed.id))
      restored.splice(state.closedIndex ?? restored.length, 0, closed);
    commit({
      tabs: restored,
      active: closed.id,
    });
    return go(closed);
  }
  const targets = JSON.stringify(tabs.map((t) => t.id));
  useVoiceTarget(JSON.stringify([storage(), current, targets]));
  useLayoutEffect(() => {
    if (!background)
      bar.current
        ?.querySelector("[aria-current]")
        ?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [current, targets, background]);
  useVoiceActions(
    [
      { phrases: [active?.pinned ? "unpin this chat" : "pin this chat"], run: pin },
      { phrases: ["close this tab", "close chat tab"], run: close },
      { phrases: ["reopen the last tab", "reopen chat tab"], run: reopen },
      ...[-1, 1].map((d) => ({
        phrases: ["move tab " + (d === 1 ? "right" : "left")],
        run: () => move(d),
      })),
      {
        phrases: ["read unread chats"],
        run: () => unread.map(label).join(". ") || "No unread open chats",
      },
      {
        phrases: ["read open chats"],
        run: () => tabs.map((t, i) => i + 1 + ". " + label(t)).join(". ") || "No open chats",
      },
      ...tabs.map((t, i) => ({
        phrases: [
          "switch to tab " + (i + 1),
          "switch to " + index.get(t.id)!.title,
          "switch to " + label(t),
        ],
        run: () => go(t),
      })),
    ].map((action) => ({ ...action, available: () => !activeDialog() && document.hasFocus() })),
  );
  if (!active || background || (tabs.length === 1 && !active.pinned && !closed)) return null;
  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1 text-xs">
      <nav
        aria-label="Open conversations"
        ref={bar}
        className="flex min-w-0 flex-1 gap-1 overflow-x-auto"
      >
        {tabs.map((t) => {
          const item = index.get(t.id)!;
          const duplicate = tabs.some((q) => q !== t && index.get(q.id)?.title === item.title);
          const needs = item.hasPendingApprovals || item.hasPendingUserInput;
          return (
            <button
              key={t.id}
              type="button"
              aria-current={t === active ? "page" : undefined}
              title={label(t)}
              className="flex max-w-48 shrink-0 items-center gap-1 rounded-md px-2 py-1.5 text-muted-foreground hover:bg-muted aria-[current]:bg-muted aria-[current]:text-foreground"
              onClick={() => go(t)}
            >
              {t.pinned && <Pin className="size-3 shrink-0" />}
              {needs ? (
                <span className="text-amber-500" aria-label="Needs you">
                  !
                </span>
              ) : item.latestRun?.status === "running" ? (
                <span aria-label="Running">●</span>
              ) : unread.includes(t) ? (
                <span aria-label="Unread" className="text-primary">
                  ●
                </span>
              ) : null}
              <span className="truncate">{duplicate ? label(t) : item.title}</span>
            </button>
          );
        })}
      </nav>
      {tabs.length > 4 && (
        <select
          className="w-6"
          aria-label="Switch chat"
          value={pos}
          onChange={(e) => go(tabs[Number(e.target.value)]!)}
        >
          {tabs.map((t, i) => (
            <option key={t.id} value={i}>
              {label(t)}
            </option>
          ))}
        </select>
      )}
      {(
        [
          [ChevronLeft, "Move tab left", () => move(-1), pos > 0],
          [ChevronRight, "Move tab right", () => move(1), pos < tabs.length - 1],
          [
            active.pinned ? PinOff : Pin,
            active.pinned ? "Unpin this chat" : "Pin this chat",
            pin,
            true,
          ],
          [
            Undo2,
            "Reopen the last tab",
            reopen,
            !!closed && index.has(closed.id) && !hidden.has(closed.id),
          ],
          [X, "Close chat tab", close, tabs.length > 1],
        ] as const
      ).map(
        ([Icon, title, act, visible]) =>
          visible && (
            <button
              key={title}
              aria-label={title}
              title={title}
              className="rounded p-1 hover:bg-muted"
              onClick={act}
            >
              <Icon className="size-3.5" />
            </button>
          ),
      )}
    </div>
  );
}
