import type { TelegramStatus } from "@orbit/contracts";

import { resolveThreadStatusPill } from "../../components/Sidebar.logic";
import { telegramStateText } from "../../components/settings/TelegramInboxCard.logic";
import {
  miniOpenHref,
  miniTelegramState,
  miniThreadState,
  type MiniStatus,
  type MiniTelegramState,
  type MiniThreadInput,
} from "./miniLogic";

// ADR-108. What the panel shows. No React here, so a test can check each rule.

/** At most this many rows in each section. */
export const PANEL_LIMITS = { needsYou: 4, running: 6, recent: 5 } as const;
export const PANEL_TELEGRAM_PATH = "/settings/connections?tab=channels";
export const PANEL_SETTINGS_PATH = "/settings";
/** The panel reads the Telegram status this often while it shows, and this often while it is hidden. */
export const PANEL_POLL_VISIBLE_MS = 5_000;
export const PANEL_POLL_HIDDEN_MS = 30_000;

export type PanelRowKind = "needsYou" | "running" | "recent";

export interface PanelRow {
  readonly key: string;
  readonly kind: PanelRowKind;
  readonly title: string;
  /** The second line: why the thread waits, or the project or the model. Null when there is none. */
  readonly secondary: string | null;
  /** The `/__open` link that opens the thread in the main window. */
  readonly href: string;
  /** The words for a screen reader. */
  readonly label: string;
}

export interface PanelSections {
  readonly needsYou: ReadonlyArray<PanelRow>;
  readonly running: ReadonlyArray<PanelRow>;
  readonly recent: ReadonlyArray<PanelRow>;
}

export const EMPTY_SECTIONS: PanelSections = { needsYou: [], running: [], recent: [] };

export const panelIsEmpty = (sections: PanelSections): boolean =>
  sections.needsYou.length === 0 && sections.running.length === 0 && sections.recent.length === 0;

const EMPTY_TITLE = "Untitled thread";

const WAITING_TEXT: Record<string, string> = {
  "Pending Approval": "Waiting for approval",
  "Awaiting Input": "Waiting for your answer",
  "Guest Request": "Guest request",
};

/** Why a waiting thread needs the owner, in words. */
export function panelWaitingText(thread: MiniThreadInput): string {
  const label = resolveThreadStatusPill({ thread })?.label ?? "";
  return WAITING_TEXT[label] ?? "Waiting for you";
}

/** The project title, else the model name, else nothing. */
export const panelSecondary = (project: string | null, model: string | null): string | null => {
  const text = (project ?? "").trim() || (model ?? "").trim();
  return text === "" ? null : text;
};

const SECTION_LABELS: Record<PanelRowKind, string> = {
  needsYou: "needs you",
  running: "running",
  recent: "recent",
};

/**
 * Group threads into the three sections. Needs you: waiting threads. Running: working threads. Recent: the other
 * threads that are not archived or deleted. Each section lists the newest activity first and has its own limit.
 * `secondaryFor` gives the project or model text of a thread. `pathFor` is the route builder of the sidebar.
 */
export function panelSections<T extends MiniThreadInput>(
  threads: ReadonlyArray<T>,
  pathFor: (thread: T) => string,
  secondaryFor: (thread: T) => string | null,
  limits: typeof PANEL_LIMITS = PANEL_LIMITS,
): PanelSections {
  type Timed = PanelRow & { readonly at: number };
  const groups: Record<PanelRowKind, Timed[]> = { needsYou: [], running: [], recent: [] };
  for (const thread of threads) {
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    const state = miniThreadState(thread);
    const kind: PanelRowKind =
      state === "waiting" ? "needsYou" : state === "running" ? "running" : "recent";
    const at = Date.parse(thread.updatedAt);
    const title = thread.title.trim() === "" ? EMPTY_TITLE : thread.title;
    const secondary = kind === "needsYou" ? panelWaitingText(thread) : secondaryFor(thread);
    groups[kind].push({
      key: `${thread.environmentId}:${thread.id}`,
      kind,
      title,
      secondary,
      href: miniOpenHref(pathFor(thread)),
      label: `${title}, ${SECTION_LABELS[kind]}${secondary === null ? "" : `, ${secondary}`}`,
      at: Number.isNaN(at) ? 0 : at,
    });
  }
  const finish = (kind: PanelRowKind): PanelRow[] =>
    groups[kind]
      .toSorted((a, b) => b.at - a.at || a.key.localeCompare(b.key))
      .slice(0, limits[kind])
      .map(({ at: _at, ...row }) => row);
  return { needsYou: finish("needsYou"), running: finish("running"), recent: finish("recent") };
}

// ---- Telegram row ----

export type PanelTone = "success" | "danger" | "idle";

export interface PanelTelegram {
  readonly text: string;
  readonly tone: PanelTone;
  readonly href: string;
}

const TELEGRAM_TONE: Record<MiniTelegramState, PanelTone> = {
  running: "success",
  error: "danger",
  off: "idle",
};

export function panelTelegram(status: TelegramStatus | null): PanelTelegram {
  return {
    text: telegramStateText(status),
    tone: TELEGRAM_TONE[miniTelegramState(status)],
    href: miniOpenHref(PANEL_TELEGRAM_PATH),
  };
}

// ---- Title of the page (the badge on the menu-bar icon) ----

const TITLE_TELEGRAM: Record<MiniTelegramState, string> = { running: "on", off: "off", error: "error" };

/** `Orbit|<needs you>|<running>|<on, off or error>`. The desktop shell reads it and shows the number next to the icon. */
export const panelTitle = (status: MiniStatus): string =>
  `Orbit|${status.waiting}|${status.running}|${TITLE_TELEGRAM[status.telegram]}`;

// ---- Keyboard ----

export type PanelNavKey = "ArrowDown" | "ArrowUp" | "Home" | "End";

/** The next item for an arrow key. It stops at the ends. `current` is -1 when no item has focus. */
export function panelNavIndex(current: number, count: number, key: PanelNavKey): number {
  if (count <= 0) return -1;
  switch (key) {
    case "Home":
      return 0;
    case "End":
      return count - 1;
    case "ArrowDown":
      return Math.min(current + 1, count - 1);
    case "ArrowUp":
      return current <= 0 ? 0 : current - 1;
  }
}

export const isPanelNavKey = (key: string): key is PanelNavKey =>
  key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End";

/** The one URL that the desktop shell accepts to hide the panel. */
export const PANEL_CLOSE_HREF = "/__close";

/** `?view=panel` in the query string of the `/mini` route. */
export const isPanelView = (search: string): boolean => new URLSearchParams(search).get("view") === "panel";
