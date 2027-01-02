// Which local-storage keys of the window also live in `~/.orbit/preferences.json`. Pure: no storage, no network.
//
// Decision table (every `orbit:` key that the code writes; `grep -rhoE "\"orbit:[a-zA-Z0-9:_.-]+\"" web/src`):
//   SYNC      client-settings:v1, theme, theme-default, themes:v1, theme-halves:v1, theme-follow-system, theme-appearance-mode, typography-advanced,
//             sidebar:*, drawer-width:*, diff-file-tree-width, usage-page-preferences:v1, ui-state:v1, right-panel-state:v2,
//             paste-as-text, prompt-link-opener, pull-request-panel-width, and the rail order and pins (ADR-078).
//   NO SYNC   voice-*: consent grants stay on this machine. renderer-state:*, terminal-state:*: session state, large.
//             *dismiss*, github-star-prompt:*, version-mismatch-dismissals:*, update-everything-result:*, snap-shot-setup-resume:*,
//             remote-open-hint-seen, chatgpt-sharing-welcome:*, connect-onboarding-opt-out: one-time flags: a dismissal belongs to a window.
//             workspace-project, last-*, composer-drafts, prompt-stash, closed-views, browser-*, project-favicons, diff-panel-state,
//             preview-*, guest-awaiting-rows, connection-runtime, cloud-auth, analytics-device-id, boot-failed-at,
//             chunk-load-reloaded, github-routing*, default-theme-applied:*: machine, project or session state, or an identity.
//   NEVER     a name with token, secret, key or password.
// The rail keys use a dot (`orbit.rail.order`). The file allows only `orbit:` keys, so the file name is `orbit:rail.order`.

import { RAIL_ORDER_KEY } from "../nav/railOrder";
import { RAIL_PINNED_KEY } from "../nav/railPins";
import { PREFERENCE_VALUE_MAX } from "../api/preferencesTypes";

const EXACT: ReadonlySet<string> = new Set([
  "orbit:client-settings:v1",
  "orbit:theme",
  "orbit:theme-default",
  "orbit:themes:v1",
  "orbit:theme-halves:v1",
  "orbit:theme-follow-system",
  "orbit:theme-appearance-mode",
  "orbit:typography-advanced",
  "orbit:diff-file-tree-width",
  "orbit:usage-page-preferences:v1",
  "orbit:ui-state:v1",
  "orbit:right-panel-state:v2",
  "orbit:paste-as-text",
  "orbit:prompt-link-opener",
  "orbit:pull-request-panel-width",
  RAIL_ORDER_KEY,
  RAIL_PINNED_KEY,
]);
const PREFIXES = ["orbit:sidebar:", "orbit:drawer-width:"] as const;
const NEVER = /token|secret|key|password|dismiss|^orbit:voice-/i;
/** The server key: `orbit:` then letters, digits and `: _ . -`. */
const SERVER_KEY = /^orbit:[A-Za-z0-9:_.-]+$/;

/** Local key -> file key, where they differ. */
const TO_FILE: Readonly<Record<string, string>> = {
  [RAIL_ORDER_KEY]: "orbit:rail.order",
  [RAIL_PINNED_KEY]: "orbit:rail.pinned",
};
const FROM_FILE: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(TO_FILE).map(([local, file]) => [file, local]));

export const toFileKey = (localKey: string): string => TO_FILE[localKey] ?? localKey;
export const fromFileKey = (fileKey: string): string => FROM_FILE[fileKey] ?? fileKey;

/** Does this local-storage key sync? */
export function isSyncedKey(localKey: string): boolean {
  if (NEVER.test(localKey)) return false;
  if (!EXACT.has(localKey) && !PREFIXES.some((prefix) => localKey.startsWith(prefix))) return false;
  return SERVER_KEY.test(toFileKey(localKey));
}

/** A value over the limit is not synced: the server refuses it. */
export const isSyncableValue = (value: string): boolean => value.length <= PREFERENCE_VALUE_MAX;
