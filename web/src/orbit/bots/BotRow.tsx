import { ChevronRight, Plus } from "lucide-react";

import { Craft } from "../../sky/Craft";
import { nameHue } from "../../sky/hues";
import { botLine, botState, hasOwnName, useOpenBotChat, type Bot, type BotState } from "./useBots";

/** A project in the chat list. Its bot is the header of its chats. */
export function BotRow({ bot, label, count, collapsed, hint, onToggle, onOpen }: {
  readonly bot: Bot;
  /** The name of the project. */
  readonly label: string;
  readonly count: number;
  readonly collapsed: boolean;
  /** What the hidden chats of a closed project do. */
  readonly hint: { readonly text: string; readonly state: BotState } | null;
  readonly onToggle: () => void;
  readonly onOpen: () => void;
}) {
  const openChat = useOpenBotChat();
  const job = bot.jobs.some((row) => row.open) ? { text: botLine(bot), state: botState(bot) } : null;
  const line = hint ?? job;
  const chats = `${count} ${count === 1 ? "chat" : "chats"}`;
  return (
    <li className="bot-row" data-testid="sidebar-project-header" data-collapsed={collapsed || undefined}>
      <button type="button" className="bot-row-main" onClick={onOpen} title={`Jobs, workers and settings of ${bot.name}`}>
        <Craft kind="station" size={28} hue={nameHue(bot.projectName)} state={botState(bot)} />
        <span>
          <b>{hasOwnName(bot) ? <>{bot.name}<i>{label}</i></> : label}</b>
          {line && <small data-state={line.state}>{line.text}</small>}
        </span>
      </button>
      <button type="button" className="bot-row-fold" aria-expanded={!collapsed} aria-label={`Chats in ${label}`} title={collapsed ? `Show ${chats}` : `Hide ${chats}`} onClick={onToggle}>
        {count}<ChevronRight aria-hidden size={13} />
      </button>
      <button type="button" aria-label={`New chat with ${bot.name}`} title={`New chat with ${bot.name}`} onClick={() => void openChat(bot.project)}>
        <Plus aria-hidden size={15} />
      </button>
    </li>
  );
}
