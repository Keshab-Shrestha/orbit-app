import type { CSSProperties } from "react";

// The same colors as the small planets of SkyView.
const HUES = [158, 42, 268, 205, 330, 18, 95, 240] as const;

/** Color and size of one small planet (class "sky-ball"). */
export const ball = (hue: number, size: number) => ({ "--hue": hue, "--ball": size + "px" }) as CSSProperties;

/** Home gives the first project the second color. This keeps a project in one color on each page. */
export const projectHue = (index: number) => HUES[(index + 1) % HUES.length]!;

/** One name always gets the same color. */
export const nameHue = (name: string) => HUES[[...name].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 9973, 7) % HUES.length]!;
