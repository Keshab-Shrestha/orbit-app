import { isAtomCommandInterrupted, squashAtomCommandFailure } from "@orbit/client-runtime/state/runtime";
import type { EnvironmentId, TelegramActionInput, TelegramStatus } from "@orbit/contracts";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useEffect, useState, type ReactNode } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import {
  TELEGRAM_POLL_MS,
  telegramPendingAction,
  telegramSectionView,
  visibleTelegramThreads,
} from "./TelegramSection.logic";

// ADR-105. The Telegram section of the Chats list: the state of the bot, new chats that wait, and the threads that Telegram chats open.
// It reads `telegram.status` at a low rate, only in the local environment.

const EXPANDED_KEY = "orbit:sidebar:telegram-section-expanded";

/** The status of the bot, the actions on it, and a slow read while the page is visible. */
export function useTelegramSidebar(primaryEnvironmentId: EnvironmentId | null) {
  const statusQuery = useEnvironmentQuery(
    primaryEnvironmentId === null
      ? null
      : serverEnvironment.telegramStatus({ environmentId: primaryEnvironmentId, input: {} }),
  );
  const act = useAtomCommand(serverEnvironment.telegramAction, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { refresh } = statusQuery;
  const enabled = primaryEnvironmentId !== null;

  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, TELEGRAM_POLL_MS);
    return () => clearInterval(timer);
  }, [enabled, refresh]);

  const status = statusQuery.data;
  const run = async (input: TelegramActionInput) => {
    if (busy || primaryEnvironmentId === null) return;
    setBusy(true);
    setProblem(null);
    const result = await act({ environmentId: primaryEnvironmentId, input });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result as never)) {
      const cause = squashAtomCommandFailure(result as never);
      setProblem(cause instanceof Error ? cause.message : String(cause));
    }
    refresh();
  };

  return {
    status,
    busy,
    problem,
    run,
    shown: primaryEnvironmentId !== null,
  };
}

export function TelegramSidebarSection<T extends { readonly id: string }>(props: {
  /** Placement classes of the list item. The sidebar pins the section to the bottom. */
  readonly className?: string;
  readonly status: TelegramStatus | null;
  readonly busy: boolean;
  readonly problem: string | null;
  readonly run: (input: TelegramActionInput) => Promise<void>;
  /** Newest first. */
  readonly threads: ReadonlyArray<T>;
  /** The row of the normal list, with the same indicators and the same route. */
  readonly renderThreadRow: (thread: T) => ReactNode;
}) {
  const { className, status, busy, problem, run, threads, renderThreadRow } = props;
  const [expanded, setExpanded] = useLocalStorage(EXPANDED_KEY, true, Schema.Boolean);
  const [showAll, setShowAll] = useState(false);
  const view = status?.hasToken ? telegramSectionView(status, busy) : null;
  const toggle = view?.toggle;
  const { shown, hiddenCount } = visibleTelegramThreads(threads, showAll);
  const dot = view?.isRunning ? "text-success-foreground" : "text-sidebar-muted-foreground";

  return (
    <li className={cn("list-none", className)} data-testid="sidebar-telegram-section">
      <div className="mx-0.5 h-8">
        <CollapsibleSectionHeader
          data-sidebar-row="shelf:telegram"
          expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          accessory={<span className="font-normal tabular-nums">{threads.length}</span>}
        >
          Telegram
        </CollapsibleSectionHeader>
      </div>
      {expanded ? (
        <div className="flex flex-col gap-px pb-1">
          {view === null ? (
            <Link to="/settings/connections" search={{ tab: "channels" }}
              className="mx-2.5 my-1 w-fit text-xs font-medium text-sidebar-foreground underline underline-offset-4">
              {status === null ? "Telegram settings" : "Connect Telegram"}
            </Link>
          ) : <>
          <div className="flex items-center gap-2 px-2.5 py-1 text-xs text-sidebar-foreground">
            <span className={dot} aria-hidden>
              ●
            </span>
            <span className="min-w-0 flex-1 truncate" data-testid="sidebar-telegram-status">
              {view.statusText}
            </span>
            {!toggle ? null : (
              <Button size="xs" variant="outline" onClick={() => void run(toggle.action)}>
                {toggle.label}
              </Button>
            )}
          </div>
          {view.pending.map((chat) => (
            <div key={chat.chatId} className="flex items-center gap-2 px-2.5 py-1 text-xs text-sidebar-foreground">
              <span className="min-w-0 flex-1 truncate">
                {chat.label} <span className="text-sidebar-muted-foreground">({chat.chatId})</span>
              </span>
              <Button size="xs" disabled={busy} onClick={() => void run(telegramPendingAction("allow", chat.chatId))}>
                Allow
              </Button>
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={busy}
                onClick={() => void run(telegramPendingAction("ignore", chat.chatId))}
              >
                Ignore
              </Button>
            </div>
          ))}
          <div className="flex items-center gap-2 px-2.5 py-1 text-2xs text-sidebar-muted-foreground">
            <span className="flex-1">{`${view.allowedCount} allowed ${view.allowedCount === 1 ? "chat" : "chats"}`}</span>
            <Link to="/settings/connections" search={{ tab: "channels" }} className="underline underline-offset-2">
              Telegram settings
            </Link>
          </div>
          </>}
          {problem === null ? null : (
            <p role="alert" className="px-2.5 text-2xs text-destructive-foreground">
              {problem}
            </p>
          )}
          <ul role="presentation" className="flex flex-col gap-px">
            {shown.map((thread) => renderThreadRow(thread))}
          </ul>
          {hiddenCount > 0 ? (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="flex h-8 w-full cursor-pointer items-center rounded-md px-2.5 text-left text-xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
            >
              {`Show more (${hiddenCount})`}
            </button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
