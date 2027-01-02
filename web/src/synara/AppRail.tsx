import type { KeyboardEvent, ReactNode } from "react";

import { GitHubCalendar } from "../components/sidebar/GitHubCalendar";
import { botState, STATE_WORDS, useBots, useOpenBotChat, useOpenThread } from "../orbit/bots/useBots";
import { usePrimaryEnvironmentId } from "../state/environments";
import type { EnvironmentId } from "@orbit/contracts";

function BotsPinned() {
  const bots = useBots();
  const openBot = useOpenBotChat();
  const environmentId = usePrimaryEnvironmentId();
  const openThread = useOpenThread((environmentId ?? "") as EnvironmentId);
  if (!bots.length) return null;
  return (
    <div className="orbit-bots-pinned px-2 pb-2">
      
      {bots.map((bot) => (
        <div key={bot.project}><div className="flex w-full items-center gap-1 rounded-lg px-1 py-0.5 hover:bg-muted">
        <button type="button" title="Open bot page" className="orbit-bot-row flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1 py-1 text-left text-sm" onClick={() => bot.chats.length && environmentId ? openThread(bot.chats[bot.chats.length - 1]!) : void openBot(bot.project)}>
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="6" fill="currentColor" opacity="0.12"/><path d="M17.5 8.5a5.5 5.5 0 1 0 .8 3.8" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"/><circle cx="18.2" cy="12.6" r="1.7" fill="#34c759"/></svg>
          <span className="min-w-0 flex-1 truncate font-semibold">{bot.projectName}</span>
          <span className="text-xs text-muted-foreground">{STATE_WORDS[botState(bot)]}</span>
        </button>
        <button type="button" title="New chat with this bot (fresh context)" aria-label={`New chat with ${bot.name}`} className="shrink-0 rounded-md px-2 py-1 text-base leading-none text-muted-foreground hover:bg-background hover:text-foreground" onClick={() => void openBot(bot.project)}>+</button>
        </div></div>
      ))}
    </div>
  );
}
import { navigateGroup } from "../lib/groupNavigation";
import { macDesktop } from "../lib/macDefaults";

const moveInGroup = (event: KeyboardEvent<HTMLElement>) => {
  if (event.currentTarget.contains(event.target as Node)) navigateGroup(event);
};

/** The one sidebar. At rest it is icons only; expanded, it pops out over the
 * page with names, search and the chats. No toggle box beside search: the
 * Chats icon and the sidebar shortcut open and close the pop-out. */
export function AppRail({
  header,
  brand,
  primary,
  items,
  threads,
  bottomItems,
  expanded,
}: {
  readonly header?: ReactNode;
  readonly brand: ReactNode;
  readonly primary: ReactNode;
  readonly items: ReactNode;
  readonly threads?: ReactNode;
  readonly bottomItems: ReactNode;
  readonly expanded: boolean;
}) {
  return (
    <div
      className="orbit-side-by-side"
      data-testid="orbit-rail"
      data-extended={expanded || undefined}
    >
      <div className="orbit-side-top">
        {brand}
      </div>
      <div className="orbit-navigation" onKeyDown={moveInGroup}>
        <nav aria-label="Main" className="orbit-pages">
          {primary}
          <div className="orbit-pins" role="group" aria-label="Pinned pages">
            {items}
          </div>
        </nav>
      </div>
      {threads && (
        <div className="orbit-conversations" hidden={!expanded}>
          <div className="orbit-chat-heading">
            <h2>Chats</h2>
            {macDesktop && <GitHubCalendar />}
          </div>
          {header}
          {threads}
        </div>
      )}
      <div className="orbit-navigation orbit-side-tools" onKeyDown={moveInGroup}>
        <nav aria-label="Sidebar controls" className="orbit-utilities">
          {bottomItems}
        </nav>
      </div>
    </div>
  );
}
