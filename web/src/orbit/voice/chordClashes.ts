// Chords that macOS or common apps already use. A warning only: the person may still keep the chord.
// Keys are canonical v2 strings without sides (`rightCmd+space` clashes like `cmd+space`). Taps never clash.
import { MODIFIER_ORDER, chordLabel, parseChord, presetFor } from "./chords";

const CLASHES: Readonly<Record<string, string>> = {
  "cmd+space": "Spotlight",
  "ctrl+space": "switching the input source",
  "opt+space": "typing a non-breaking space",
  "opt+cmd+space": "the Finder search",
  "ctrl+cmd+space": "the emoji picker",
  "cmd+tab": "the app switcher",
  "cmd+grave": "switching windows of an app",
  "cmd+q": "quitting the app",
  "cmd+w": "closing the window",
  "cmd+h": "hiding the app",
  "cmd+m": "minimizing the window",
  "cmd+c": "Copy",
  "cmd+v": "Paste",
  "cmd+x": "Cut",
  "cmd+z": "Undo",
  "shift+cmd+z": "Redo",
  "cmd+a": "Select All",
  "shift+cmd+3": "a screenshot",
  "shift+cmd+4": "a screenshot",
  "shift+cmd+5": "the screenshot tools",
  "ctrl+cmd+q": "locking the screen",
  "ctrl+cmd+f": "full screen",
  "ctrl+left": "switching Spaces",
  "ctrl+right": "switching Spaces",
  "ctrl+up": "Mission Control",
  "ctrl+down": "App Exposé",
  "fn+e": "the emoji picker",
  "fn+f": "full screen",
  "fn+q": "Quick Note",
  "fn+c": "Control Center",
  "fn+n": "Notification Center",
  "fn+h": "showing the desktop",
};

/** The chord without sides, in canonical order, or null for a tap or a chord that does not parse. */
function sideless(chord: string): string | null {
  const parsed = parseChord(chord);
  if (!parsed.ok || parsed.chord.isTap) return null;
  const mods = MODIFIER_ORDER.filter((name) => parsed.chord.tokens.some((token) => token.modifier === name));
  const keys = parsed.chord.tokens.filter((token) => token.kind === "key").map((token) => token.name);
  return [...mods, ...keys].join("+");
}

/**
 * A sentence that names what the chord already does on macOS, or null when no clash is known.
 * The five presets never warn: they are the safe list (Fn alone is covered by the Globe hint, `FN_HINT`).
 */
export function macClash(chord: string): string | null {
  if (presetFor(chord)) return null;
  const key = sideless(chord);
  const use = key === null ? undefined : CLASHES[key];
  if (key === null || use === undefined) return null;
  return `${chordLabel(key)} is already used by macOS or apps for ${use}. It may not work well.`;
}
