import { ball, nameHue } from "./hues";

const PATH = [
  ["Report", "You add a bug, or the bot reads new issues"],
  ["Reproduce", "An agent shows the failure in a test"],
  ["Fix", "You confirm, then the agent repairs it"],
  ["Review", "A second agent checks the change"],
] as const;

/** The way of a bug through a bot, before the first bot exists. */
export function BotPath() {
  return (
    <ol className="bot-path">
      {PATH.map(([title, text], index) => (
        <li key={title}><span className="sky-ball" aria-hidden style={ball([42, 330, 205, 158][index]!, 34)} /><strong>{title}</strong><span>{text}</span></li>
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
          <span className="sky-ball" aria-hidden style={ball(nameHue(bot.name), 30)} />
          <strong>{bot.name}</strong>
          <span>{bot.paused ? "Paused" : bot.automatic ? "Scans every 10 min" : "Works when you ask"}</span>
        </button>
      ))}
    </div>
  );
}
