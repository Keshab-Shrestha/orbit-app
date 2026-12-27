import type { TelegramStatus } from "@orbit/contracts";

// ADR-106. What the "Open Orbit when I log in" toggle shows. Generic on purpose: it can move to General settings.

export type OpenAtLoginState = TelegramStatus["openAtLogin"];

export const OPEN_AT_LOGIN_TITLE = "Open Orbit when I log in";
export const OPEN_AT_LOGIN_NOTE =
  "Adds a login item to your Mac. Turn it off to remove it. macOS may show a notice that a background item was added.";
export const OPEN_AT_LOGIN_STALE_NOTE = "Orbit moved. Turn the toggle off and on again.";
export const OPEN_AT_LOGIN_UNAVAILABLE_NOTE = "Open at login works only in the installed Orbit app.";

export interface OpenAtLoginView {
  readonly checked: boolean;
  /** `stale` stays enabled: the owner turns it off, then on. */
  readonly disabled: boolean;
  readonly note: string;
}

/** `state` is null before the first status. */
export function openAtLoginView(state: OpenAtLoginState | null, busy: boolean): OpenAtLoginView {
  const note =
    state === "stale" ? OPEN_AT_LOGIN_STALE_NOTE : state === "unavailable" ? OPEN_AT_LOGIN_UNAVAILABLE_NOTE : OPEN_AT_LOGIN_NOTE;
  return {
    checked: state === "on" || state === "stale",
    disabled: busy || state === null || state === "unavailable",
    note,
  };
}
