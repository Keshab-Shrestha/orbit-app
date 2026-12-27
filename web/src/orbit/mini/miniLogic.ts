import type { TelegramStatus } from "@orbit/contracts";

import { resolveThreadStatusPill } from "../../components/Sidebar.logic";

// ADR-107. What the mini bar shows. No React here, so a test can check each rule.

export const MINI_PATH = "/mini";
/** The window is 34 px high when collapsed and 340 px when expanded. Rust sets the size; the page reads it. */
export const MINI_COLLAPSED_MAX_HEIGHT = 100;
export const MINI_TITLE_SEED_LENGTH = 60;

export type MiniLayout = "collapsed" | "expanded";

export const miniLayout = (height: number): MiniLayout =>
  height < MINI_COLLAPSED_MAX_HEIGHT ? "collapsed" : "expanded";

/** True for the mini route. The app root then skips the parts that only the main window needs. */
export const isMiniPath = (pathname: string): boolean =>
  pathname === MINI_PATH || pathname === `${MINI_PATH}/`;

/** The one URL that the desktop shell accepts to open the main window. Rust checks the path again. */
export const miniOpenHref = (to: string): string => `/__open?to=${encodeURIComponent(to)}`;

// ---- Status dots ----

export type MiniThreadState = "running" | "waiting";
export type MiniTelegramState = "running" | "off" | "error";

interface PillInput {
  readonly thread: Parameters<typeof resolveThreadStatusPill>[0]["thread"];
}

export type MiniThreadInput = PillInput["thread"] & {
  readonly id: string;
  readonly environmentId: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
};

/** Running: the agent works. Waiting: the agent needs the owner (an approval, an answer or a guest request). */
export function miniThreadState(thread: MiniThreadInput): MiniThreadState | null {
  if (thread.archivedAt !== null || thread.deletedAt !== null) return null;
  switch (resolveThreadStatusPill({ thread })?.label) {
    case "Working":
    case "Connecting":
      return "running";
    case "Pending Approval":
    case "Awaiting Input":
    case "Guest Request":
      return "waiting";
    default:
      return null;
  }
}

export function miniTelegramState(
  status: Pick<TelegramStatus, "state" | "hasToken"> | null,
): MiniTelegramState {
  if (status === null || !status.hasToken) return "off";
  if (status.state === "running" || status.state === "starting") return "running";
  return status.state === "error" ? "error" : "off";
}

export interface MiniStatus {
  readonly running: number;
  readonly waiting: number;
  readonly telegram: MiniTelegramState;
}

export function miniStatus(
  threads: ReadonlyArray<MiniThreadInput>,
  telegram: Pick<TelegramStatus, "state" | "hasToken"> | null,
): MiniStatus {
  let running = 0;
  let waiting = 0;
  for (const thread of threads) {
    const state = miniThreadState(thread);
    if (state === "running") running += 1;
    if (state === "waiting") waiting += 1;
  }
  return { running, waiting, telegram: miniTelegramState(telegram) };
}

/** The words that name the dots. Colour never stands alone. */
export function miniStatusLabel(status: MiniStatus): string {
  const telegram = { running: "running", off: "off", error: "has an error" }[status.telegram];
  return `${status.running} running, ${status.waiting} need you, Telegram ${telegram}`;
}

// ---- Quick message ----

export interface QuickState {
  readonly receipt?: string | undefined;
  readonly text: string;
  readonly sending: boolean;
  readonly error: string | null;
}

export type QuickAction =
  | { readonly type: "edit"; readonly text: string }
  | { readonly type: "submit" }
  | { readonly type: "done"; readonly receipt?: string | undefined }
  | { readonly type: "fail"; readonly message: string };

export const QUICK_INITIAL: QuickState = { text: "", sending: false, error: null };

export const canSubmitQuick = (state: QuickState): boolean =>
  !state.sending && state.text.trim() !== "";

export function quickReduce(state: QuickState, action: QuickAction): QuickState {
  switch (action.type) {
    case "edit":
      return state.sending ? state : { ...state, text: action.text, error: null };
    case "submit":
      return canSubmitQuick(state) ? { ...state, receipt: undefined, sending: true, error: null } : state;
    case "done":
      return action.receipt ? {...QUICK_INITIAL, receipt:action.receipt} : QUICK_INITIAL;
    case "fail":
      return { ...state, sending: false, error: action.message };
  }
}

/** Enter sends. Shift+Enter and Enter while an input method composes text do nothing. */
export function quickKeyAction(input: {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
}): "send" | "ignore" {
  return input.key === "Enter" && !input.shiftKey && !input.isComposing ? "send" : "ignore";
}

const MAX_ERROR_LENGTH = 120;
const FALLBACK_ERROR = "Could not start the thread.";

/** A short text for the owner. It never holds the message text. */
export function quickErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message.trim() : "";
  if (message === "") return FALLBACK_ERROR;
  return message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH - 1)}…` : message;
}

export const quickTitleSeed = (text: string): string =>
  text.trim().replace(/\s+/gu, " ").slice(0, MINI_TITLE_SEED_LENGTH);
