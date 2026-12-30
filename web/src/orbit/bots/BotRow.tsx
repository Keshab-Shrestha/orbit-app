import { MessageSquarePlus } from "lucide-react";

import { Craft } from "../../sky/Craft";
import { nameHue } from "../../sky/hues";
import { botLine, botState, useBots, useOpenBotChat } from "./useBots";

/** The bot on top of the chats of its project. */
export function BotRow({ project }: { readonly project: string }) {
  const bot = useBots().find((row) => row.project === project);
  const openChat = useOpenBotChat();
  if (!bot) return null;
  const state = botState(bot);
  return (
    <li className="bot-row">
      <button type="button" onClick={() => void openChat(project)} aria-label={`New chat with ${bot.name}. ${botLine(bot)}`} title={`New chat with ${bot.name}`}>
        <Craft kind="station" size={34} name={bot.name} hue={nameHue(bot.projectName)} state={state} />
        <span><b>{bot.name}</b><small data-state={state}>{botLine(bot)}</small></span>
        <MessageSquarePlus aria-hidden size={15} />
      </button>
    </li>
  );
}
