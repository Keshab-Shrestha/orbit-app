import { Bug, FlaskConical, ShieldCheck, Wrench } from "lucide-react";
import { Craft } from "./Craft";
import { nameHue } from "./hues";

const PATH = [
  [Bug, "Report", "You add a bug, or the bot reads new issues"],
  [FlaskConical, "Reproduce", "An agent shows the failure in a test"],
  [Wrench, "Fix", "You confirm, then the agent repairs it"],
  [ShieldCheck, "Review", "A second agent checks the change"],
] as const;

/** The way of a bug through a bot, before the first bot exists. */
export function BotPath() {
  return (
    <ol className="bot-path">
      {PATH.map(([Icon, title, text]) => (
        <li key={title}><i aria-hidden><Icon size={17} /></i><strong>{title}</strong><span>{text}</span></li>
      ))}
    </ol>
  );
}

/** One card for each bot. */
export function BotPicker({ bots, current, onPick }: {
  readonly bots: ReadonlyArray<{ readonly id: string; readonly name: string; readonly paused: boolean; readonly automatic: boolean }>;
  readonly current: string;
  readonly onPick: (id: string) => void;
}) {
  return (
    <div className="bot-picker" role="group" aria-label="Bots">
      {bots.map((bot) => (
        <button key={bot.id} type="button" aria-pressed={bot.id === current} onClick={() => onPick(bot.id)}>
          <Craft kind="lander" size={40} hue={nameHue(bot.name)} />
          <strong>{bot.name}</strong>
          <span>{bot.paused ? "Paused" : bot.automatic ? "Scans every 10 min" : "Works when you ask"}</span>
        </button>
      ))}
    </div>
  );
}
