import { ChevronRight, Plus, Users } from "lucide-react";

import { BotFace } from "./BotFace";
import "./bots.css";
import { openTeam } from "./openTeam";
import { botLine, botState, hasOwnName, useOpenBotChat, type Bot, type BotState } from "./useBots";

/** A project in the chat list. Its bot is the header of its chats. A click opens the window of the bot. */
export function BotRow({ bot, label, count, collapsed, isOpen, hint, onToggle }: {
  readonly bot: Bot;
  /** The name of the project. */
  readonly label: string;
  readonly count: number;
  readonly collapsed: boolean;
  /** The window of this bot is open. */
  readonly isOpen: boolean;
  /** What the hidden chats of a closed project do. */
  readonly hint: { readonly text: string; readonly state: BotState } | null;
  readonly onToggle: () => void;
}) {
  const openChat = useOpenBotChat();
  const text = botLine(bot);
  const line = hint ?? (text && { text, state: botState(bot) });
  const chats = `${count} ${count === 1 ? "chat" : "chats"}`;
  const open = () => void openChat(bot.project);
  return (
    <li className="bot-row" data-testid="sidebar-project-header" data-collapsed={collapsed || undefined}>
      <button type="button" className="bot-row-main" aria-current={isOpen ? "page" : undefined} onClick={open} title={`Open ${bot.name}`}>
        <BotFace bot={bot} size={18} />
        <b>{hasOwnName(bot) ? <>{bot.name}<i>{label}</i></> : label}</b>
        {line && <small data-state={line.state}>{line.text}</small>}
      </button>
      <span>
        <button type="button" aria-expanded={!collapsed} aria-label={`Chats in ${label}`} title={collapsed ? `Show ${chats}` : `Hide ${chats}`} onClick={onToggle}>
          {count}<ChevronRight aria-hidden size={13} />
        </button>
        <button type="button" aria-label={`Team of ${label}`} title="Choose the bots of this project" onClick={() => openTeam(bot.project)}>
          <Users aria-hidden size={13} />
        </button>
        <button type="button" aria-label={`New chat with ${bot.name}`} title={`New chat with ${bot.name}`} onClick={open}>
          <Plus aria-hidden size={15} />
        </button>
      </span>
    </li>
  );
}
