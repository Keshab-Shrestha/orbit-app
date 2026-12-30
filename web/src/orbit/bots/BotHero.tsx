import { InlineButton } from "../../components/ui/button";
import { Craft } from "../../sky/Craft";
import { nameHue } from "../../sky/hues";
import { botLine, botState, setChatBot, type Bot } from "./useBots";

/** The start of an empty chat with a bot. */
export function BotHero({ bot, thread }: { readonly bot: Bot; readonly thread: string }) {
  return (
    <div data-draft-hero="" className="bot-hero">
      <Craft kind="station" size={72} name={bot.name} hue={nameHue(bot.projectName)} state={botState(bot)} />
      <h1>{bot.name}</h1>
      <p>
        {botLine(bot)}. This chat already knows the project notes and the jobs.{" "}
        <InlineButton onClick={() => void setChatBot(bot.project, thread, false)}>Chat without the bot</InlineButton>
      </p>
    </div>
  );
}
