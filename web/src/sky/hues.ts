/** The colors of teams, in order. */
export const HUES = [158, 42, 268, 205, 330, 18, 95, 240] as const;

/** One name always gets the same color, so a project looks the same on each page. */
export const nameHue = (name: string) => HUES[[...name].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 9973, 7) % HUES.length]!;
