import { Craft } from "../../sky/Craft";
import { nameHue } from "../../sky/hues";
import { botLine, botState, type Bot } from "./useBots";

/** The start of an empty chat with a bot. */
export function BotHero({ bot }: { readonly bot: Bot }) {
  return (
    <div data-draft-hero="" className="bot-hero">
      <Craft kind="station" size={96} name={bot.name} hue={nameHue(bot.projectName)} state={botState(bot)} />
      <h1>{bot.name}</h1>
      <p>{botLine(bot)}. This chat already knows the project notes and the jobs.</p>
    </div>
  );
}
