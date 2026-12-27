// The rail shows a few pinned destinations. The rest live under "More". The pinned ids are kept in local storage.
// Chats and Settings are fixed and are not in this list.

export const RAIL_PINNED_KEY = "orbit.rail.pinned";
export const PULL_REQUESTS_ID = "pull-requests";
export const USAGE_ID = "usage";

/** What the rail shows until the owner pins more. */
export const DEFAULT_PINNED: ReadonlyArray<string> = ["fleet", "agents", "automations", "workspace"];

/** Every destination that can be in the rail or in More. Pull requests is left out when the app does not support it. */
export function railDestinationIds(pageIds: ReadonlyArray<string>, pullRequestsSupported: boolean): string[] {
  return [...pageIds.filter((id) => id !== "dashboard" && id !== "backup"), ...(pullRequestsSupported ? [PULL_REQUESTS_ID] : []), USAGE_ID];
}

/** The saved pinned ids that are known, once each. A saved value that is not a list gives the default. */
export function normalizePinned(saved: unknown, knownIds: ReadonlyArray<string>): string[] {
  const source = Array.isArray(saved) ? saved : DEFAULT_PINNED;
  const migrated = source.map(id => {
    if (id === "projects" && !knownIds.includes(id)) return "workspace";
    if (id === "apps" && !knownIds.includes(id)) return "library";
    return id;
  });
  return knownIds.filter((id) => migrated.includes(id));
}

/** Pinned ids first-class in the rail, the others in More. Both keep the order of `orderedIds`. */
export function splitRail(
  orderedIds: ReadonlyArray<string>,
  pinned: ReadonlyArray<string>,
): { shown: string[]; more: string[] } {
  return {
    shown: orderedIds.filter((id) => pinned.includes(id)),
    more: orderedIds.filter((id) => !pinned.includes(id)),
  };
}

/** Pins an unpinned id and unpins a pinned one. An unknown id changes nothing. */
export function togglePinned(
  pinned: ReadonlyArray<string>,
  id: string,
  knownIds: ReadonlyArray<string>,
): string[] {
  if (!knownIds.includes(id)) return [...pinned];
  return pinned.includes(id) ? pinned.filter((p) => p !== id) : [...pinned, id];
}

/** The sum of what waits in the hidden destinations. */
export function hiddenBadgeTotal(moreIds: ReadonlyArray<string>, countFor: (id: string) => number): number {
  return moreIds.reduce((sum, id) => sum + Math.max(0, countFor(id)), 0);
}

export function readRailPinned(knownIds: ReadonlyArray<string>, defaults: ReadonlyArray<string> = DEFAULT_PINNED): string[] {
  try {
    const raw = window.localStorage.getItem(RAIL_PINNED_KEY);
    return normalizePinned(raw === null ? defaults : JSON.parse(raw), knownIds);
  } catch {
    return normalizePinned(defaults, knownIds);
  }
}

export function writeRailPinned(ids: ReadonlyArray<string>): void {
  try {
    window.localStorage.setItem(RAIL_PINNED_KEY, JSON.stringify(ids));
    window.dispatchEvent(new Event("orbit-pins"));
  } catch {
    // Private window or blocked storage: the pins last until the window closes.
  }
}
