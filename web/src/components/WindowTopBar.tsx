import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@orbit/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@orbit/client-runtime/state/models";
import { type EnvironmentId, PROVIDER_DISPLAY_NAMES } from "@orbit/contracts";
import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  formatDuration,
  type LimitPool,
} from "@orbit/shared/usageLimits";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon, GaugeIcon, SearchIcon, SquarePenIcon } from "lucide-react";
import { useState } from "react";

import { openCommandPalette } from "../commandPaletteBus";
import { startFreshChat } from "../hooks/startFreshChat";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { shortcutLabelForCommand } from "../keybindings";
import { useCheckoutWaits } from "../lib/checkoutWaits";
import { useInbox } from "../orbit/inbox/useInbox";
import { StatusDot } from "../orbit/ui";
import { useVisibleThreadShells } from "../state/entities";
import { useEnvironments } from "../state/environments";
import { environmentPresentations } from "../state/presentation";
import { primaryServerKeybindingsAtom } from "../state/server";
import { resolveSidebarThreadStatus } from "./Sidebar.logic";
import { HistoryNavigationButton } from "./sidebar/SidebarChrome";
import { Button } from "./ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "./ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { readUsagePagePreferences } from "./usage/usagePagePreferences";
import { PROVIDER_PRESENTATION } from "./usage/usageProviders";
import { isWindowOverlay } from "./WindowTitleStrip";

const WORKING = new Set(["working", "preparing"]);
/** At this share left or less, the limit shows in the warning colour. */
const LOW_LIMIT_PERCENT = 20;

type WorkingThread = Parameters<typeof resolveSidebarThreadStatus>[0] &
  Pick<EnvironmentThreadShell, "id" | "title" | "environmentId" | "archivedAt" | "deletedAt">;

/** Chats with a run in progress on a connected machine. An offline machine only has its last known state. */
export function workingChats<T extends WorkingThread>(
  threads: readonly T[],
  connected: ReadonlySet<EnvironmentId>,
): readonly T[] {
  return threads.filter(
    (thread) =>
      !thread.archivedAt &&
      !thread.deletedAt &&
      connected.has(thread.environmentId) &&
      WORKING.has(resolveSidebarThreadStatus(thread)),
  );
}

export interface PlanLimit {
  readonly provider: string;
  readonly window: string;
  readonly left: number;
  readonly resets: string | null;
}

/** The window with the least left for each provider, the tightest provider first. */
export function planLimits(pools: readonly LimitPool[], now: number): readonly PlanLimit[] {
  return pools
    .flatMap((pool) => {
      const [tightest] = [...displayLimitWindows(pool)].sort(
        (a, b) => a.remainingPercent - b.remainingPercent,
      );
      if (!tightest) return [];
      const resetAt = tightest.resets.map((reset) => reset.at).filter((at) => at > now);
      return [
        {
          provider: PROVIDER_DISPLAY_NAMES[pool.driver] ?? pool.driver,
          window: tightest.label,
          left: Math.round(tightest.remainingPercent),
          resets: resetAt.length ? `resets in ${formatDuration(Math.min(...resetAt) - now)}` : null,
        },
      ];
    })
    .sort((a, b) => a.left - b.left);
}

const limitLine = (limit: PlanLimit): string =>
  [`${limit.provider} ${limit.left}% left`, limit.window, limit.resets].filter(Boolean).join(" · ");

interface WindowTopBarViewProps {
  readonly limits: readonly PlanLimit[];
  readonly needsYou: number;
  readonly working: readonly Pick<WorkingThread, "id" | "title" | "environmentId">[];
  readonly onNewChat: () => void;
}

export function WindowTopBarView({ limits, needsYou, working, onNewChat }: WindowTopBarViewProps) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const navigate = useNavigate();
  const paletteShortcut = shortcutLabelForCommand(keybindings, "commandPalette.toggle");
  const newChatShortcut = shortcutLabelForCommand(keybindings, "chat.new");
  const [limit] = limits;
  const needsYouLabel = `${needsYou} ${needsYou === 1 ? "needs" : "need"} you`;
  return (
    <div role="group" aria-label="Window controls" className="orbit-top-bar">
      <div className="flex items-center gap-0.5">
        <HistoryNavigationButton direction="back" onBackdrop={false} />
        <HistoryNavigationButton direction="forward" onBackdrop={false} />
        <Tooltip>
          <TooltipTrigger
            render={<Button aria-label="New chat" onClick={onNewChat} size="icon-sm" variant="ghost" />}
          >
            <SquarePenIcon className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup side="bottom">
            New chat{newChatShortcut ? ` (${newChatShortcut})` : ""}
          </TooltipPopup>
        </Tooltip>
      </div>
      <button type="button" className="orbit-top-bar-search" onClick={() => openCommandPalette()}>
        <SearchIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-start">Search or run a command</span>
        {paletteShortcut ? <kbd>{paletteShortcut}</kbd> : null}
      </button>
      <div className="flex items-center justify-end">
        {limit ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Link
                  to="/usage"
                  aria-label={`Open Usage, ${limitLine(limit)}`}
                  className="orbit-top-bar-status"
                  data-low={limit.left <= LOW_LIMIT_PERCENT || undefined}
                />
              }
            >
              <GaugeIcon aria-hidden="true" className="size-3.5" />
              {limit.provider} {limit.left}% left
            </TooltipTrigger>
            <TooltipPopup side="bottom">
              {limits.map((entry) => (
                <div key={entry.provider}>{limitLine(entry)}</div>
              ))}
            </TooltipPopup>
          </Tooltip>
        ) : null}
        {needsYou > 0 ? (
          <Link
            to="/orbit/work"
            search={{ tab: "inbox" }}
            aria-label={`Open Inbox, ${needsYouLabel}`}
            className="orbit-top-bar-status"
          >
            <StatusDot tone="warn" label={needsYouLabel} />
          </Link>
        ) : null}
        {working.length > 0 ? (
          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label={`${working.length} working, show chats`}
                  className="orbit-top-bar-status"
                />
              }
            >
              <StatusDot tone="live" label={`${working.length} working`} />
              <ChevronDownIcon aria-hidden="true" className="size-3" />
            </MenuTrigger>
            <MenuPopup side="bottom" align="end" className="w-72" aria-label="Working chats">
              {working.map((thread) => (
                <MenuItem
                  key={threadKey({ environmentId: thread.environmentId, threadId: thread.id })}
                  onClick={() =>
                    void navigate({
                      to: "/$environmentId/$threadId",
                      params: { environmentId: thread.environmentId, threadId: thread.id },
                    })
                  }
                >
                  <span className="truncate">{thread.title}</span>
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuItem onClick={() => void navigate({ to: "/orbit/fleet" })}>Open Activity</MenuItem>
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
    </div>
  );
}

function usePlanLimits(): readonly PlanLimit[] {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const now = Date.parse(useNowMinute());
  // The providers the owner hid on the Usage page stay hidden here too.
  const [hidden] = useState(
    () =>
      new Set(
        (readUsagePagePreferences().hiddenProviders ?? []).map(
          (provider) => PROVIDER_PRESENTATION[provider].driverKind,
        ),
      ),
  );
  const accounts = collectLimitAccounts(presentations).filter((a) => !hidden.has(a.driver));
  return planLimits(collectLimitPools(accounts, now), now);
}

function ConnectedWindowTopBar() {
  const threads = useVisibleThreadShells();
  const { environments } = useEnvironments();
  const newThreadContext = useHandleNewThread();
  const connected = new Set(
    environments.filter((e) => e.connection.phase === "connected").map((e) => e.environmentId),
  );
  const waits = useCheckoutWaits(threads.some((thread) => thread.runtime?.status === "starting"));
  return (
    <WindowTopBarView
      limits={usePlanLimits()}
      needsYou={useInbox().counts.attention}
      working={workingChats(threads, connected).filter((thread) => !waits.has(thread.id))}
      onNewChat={() => void startFreshChat(newThreadContext)}
    />
  );
}

/** Controls over the title strip of the Mac window. The gaps let the strip below take the drag. */
export function WindowTopBar() {
  return isWindowOverlay() ? <ConnectedWindowTopBar /> : null;
}
