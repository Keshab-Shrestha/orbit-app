import type { PrefsStorage } from "./prefsSync";

/** Syncs with the other preferences, so the move happens once for all windows and devices of one Orbit. */
const MARKER = "orbit:theme-default";
const DEFAULT_THEME = "paper";
/** The themes that an earlier Orbit started with, and the mode that each one shows without a saved mode. */
const EARLIER_DEFAULTS: ReadonlyMap<string, string> = new Map([
  ["system", "system"],
  ["light", "light"],
  ["dark", "dark"],
  ["orbit-void", "dark"],
  ["orbit-daylight", "light"],
  ["umber", "dark"],
]);

/**
 * Paper is the default since 2026-12-31. A profile on an earlier default moves to it once and
 * keeps its light or dark mode. A custom theme, a color theme or a mix stays. Call it after the first
 * read of the preference file, because the file replaces local values.
 */
export function moveToDefaultTheme(storage: PrefsStorage, notify: (key: string, value: string) => void) {
  if (storage.getItem(MARKER) === DEFAULT_THEME) return;
  const write = (key: string, value: string) => {
    storage.setItem(key, value);
    notify(key, value);
  };
  const saved = storage.getItem("orbit:theme");
  const mode = saved === null ? undefined : EARLIER_DEFAULTS.get(saved);
  const mix = storage.getItem("orbit:theme-halves:v1") ?? "{}";
  if (mode !== undefined && mix === "{}") {
    if (storage.getItem("orbit:theme-appearance-mode") === null) {
      const follows = storage.getItem("orbit:theme-follow-system") === "true";
      write("orbit:theme-appearance-mode", follows ? "system" : mode);
    }
    write("orbit:theme", DEFAULT_THEME);
  }
  write(MARKER, DEFAULT_THEME);
}
