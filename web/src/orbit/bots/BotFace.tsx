import type { CSSProperties } from "react";

import { nameHue } from "../../sky/hues";
import type { CraftKind } from "../../sky/craftKind";
import type { Bot } from "./useBots";
import "./bots.css";

/** The body of each face, and the place of its two eyes. No body is round: the owner does not want colored balls. */
const FACES: Readonly<Record<CraftKind | "bot", { readonly body: string; readonly eyes: readonly [x: number, y: number, tilt: number] }>> = {
  // A bot: a wide head with two ears.
  bot: { body: "M12 8 24 15H40L52 8Q57 18 57 32V44Q57 56 45 56H19Q7 56 7 44V32Q7 18 12 8z", eyes: [32, 35, 0] },
  // Research: a drop.
  scope: { body: "M32 5C37 17 57 24 57 40Q57 59 32 59Q7 59 7 40C7 24 27 17 32 5z", eyes: [38, 36, 4] },
  // Words: a page with one cut corner.
  dish: { body: "M10 10H38L54 26V54H10z", eyes: [28, 36, 0] },
  // Shapes: a flower with four leaves.
  sat: { body: "M32 15C34 3 56 3 56 17C62 21 62 27 51 32C62 37 62 43 56 47C56 61 34 61 32 49C30 61 8 61 8 47C2 43 2 37 13 32C2 27 2 21 8 17C8 3 30 3 32 15z", eyes: [32, 32, 0] },
  // Checks: a shield.
  pod: { body: "M32 6 54 13V32Q54 50 32 59Q10 50 10 32V13z", eyes: [34, 29, -6] },
  // Builds: a block.
  lander: { body: "M10 17 34 8 56 14 54 50 33 57 9 51z", eyes: [26, 36, 0] },
  // Other work: a hill.
  rocket: { body: "M32 9 57 54H7z", eyes: [30, 41, 10] },
};

/** What the eyes do. An awake face blinks. A working face also looks around. */
export type Mood = "still" | "awake" | "working";

/** The face of a bot or a worker. The shape says what it does, and the color is its own. */
export function Face({ kind, hue, size, mood = "still" }: { readonly kind: CraftKind | "bot"; readonly hue: number; readonly size: number; readonly mood?: Mood }) {
  const { body, eyes: [x, y, tilt] } = FACES[kind];
  return (
    <span className="face" data-mood={mood} style={{ "--hue": hue, "--size": `${size}px`, "--x": x / 64, "--y": y / 64, "--tilt": `${tilt}deg` } as CSSProperties} aria-hidden>
      <svg viewBox="0 0 64 64"><path d={body} /></svg>
      <svg viewBox="-10 -7.5 20 15" className="face-eyes"><rect x="-10" y="-7.5" width="6.5" height="15" rx="3.25" /><rect x="3.5" y="-7.5" width="6.5" height="15" rx="3.25" /></svg>
    </span>
  );
}

/** The face of a bot. All bots have one shape. The color comes from its name, so it looks the same in each project. */
export const BotFace = ({ bot, size, mood }: { readonly bot: Pick<Bot, "name">; readonly size: number; readonly mood?: Mood }) =>
  <Face kind="bot" size={size} hue={nameHue(bot.name)} {...(mood ? { mood } : {})} />;
