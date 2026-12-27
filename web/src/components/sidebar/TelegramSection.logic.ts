import {
  isTelegramThread,
  type EnvironmentId,
  type TelegramActionInput,
  type TelegramChatEntry,
  type TelegramStatus,
} from "@orbit/contracts";

import { telegramStateText } from "../settings/TelegramInboxCard.logic";

// ADR-105. What the Telegram section of the Chats list shows. No React here, so a test can check each rule.

export const TELEGRAM_THREADS_SHOWN = 15;
/** The status is read again at most this often, and only while the list is visible. */
export const TELEGRAM_POLL_MS = 10_000;

interface ThreadLike {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly updatedAt: string;
}

/** The threads of Telegram chats in one environment, newest first. */
export function telegramThreadsOf<T extends ThreadLike>(
  threads: ReadonlyArray<T>,
  environmentId: EnvironmentId,
): T[] {
  return threads
    .filter((thread) => thread.environmentId === environmentId && isTelegramThread(thread.id))
    .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

/** While the section exists, the normal list leaves these threads out, so no thread shows twice. */
export function withoutTelegramThreads<T extends ThreadLike>(
  threads: ReadonlyArray<T>,
  environmentId: EnvironmentId | null,
  sectionShown: boolean,
): ReadonlyArray<T> {
  if (!sectionShown || environmentId === null) return threads;
  return threads.filter((thread) => !(thread.environmentId === environmentId && isTelegramThread(thread.id)));
}

/** Search keeps every thread, also the ones the section lists. */
export function searchableWithTelegram<T>(
  searchable: ReadonlyArray<T>,
  telegramThreads: ReadonlyArray<T>,
): ReadonlyArray<T> {
  return telegramThreads.length === 0 ? searchable : [...searchable, ...telegramThreads];
}

export function visibleTelegramThreads<T>(
  threads: ReadonlyArray<T>,
  showAll: boolean,
): { readonly shown: ReadonlyArray<T>; readonly hiddenCount: number } {
  if (showAll || threads.length <= TELEGRAM_THREADS_SHOWN) return { shown: threads, hiddenCount: 0 };
  return { shown: threads.slice(0, TELEGRAM_THREADS_SHOWN), hiddenCount: threads.length - TELEGRAM_THREADS_SHOWN };
}

export interface TelegramSectionView {
  /** For example `Running @botname`, `Paused`, `Off`, `Retrying in 30 s`, `Error: ...`. */
  readonly statusText: string;
  readonly isRunning: boolean;
  /** Pause while the bot runs or starts. Start otherwise. Null while an action runs. */
  readonly toggle: { readonly label: "Pause" | "Start"; readonly action: TelegramActionInput } | null;
  readonly pending: ReadonlyArray<TelegramChatEntry>;
  readonly allowedCount: number;
}

export function telegramSectionView(status: TelegramStatus, busy: boolean): TelegramSectionView {
  const live = status.state === "running" || status.state === "starting";
  return {
    statusText: telegramStateText(status),
    isRunning: status.state === "running",
    toggle: busy
      ? null
      : live
        ? { label: "Pause", action: { action: "stop" } }
        : { label: "Start", action: { action: "start" } },
    pending: status.pending,
    allowedCount: status.allowedChats.length,
  };
}

export const telegramPendingAction = (kind: "allow" | "ignore", chatId: string): TelegramActionInput =>
  kind === "allow" ? { action: "allowChat", chatId } : { action: "ignorePending", chatId };
