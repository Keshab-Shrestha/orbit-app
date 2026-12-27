// ADR-078. The owner can drag the Orbit page icons of the rail into another order. The order is a list of page ids
// that the window keeps in local storage. A page that is not in the list keeps its place from the default order.

export const RAIL_ORDER_KEY = "orbit.rail.order";

/** The saved ids that are still pages, in the saved order, then the other pages in their default order. */
export function orderIds(defaultIds: ReadonlyArray<string>, saved: unknown): string[] {
  const known = new Set(defaultIds);
  const kept = Array.isArray(saved)
    ? saved.filter((id, index): id is string => typeof id === "string" && known.has(id) && saved.indexOf(id) === index)
    : [];
  return [...kept, ...defaultIds.filter((id) => !kept.includes(id))];
}

/** Puts `from` where `to` is. The ids between them move by one. A wrong id changes nothing. */
export function moveId(ids: ReadonlyArray<string>, from: string, to: string): string[] {
  const fromIndex = ids.indexOf(from);
  const toIndex = ids.indexOf(to);
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return [...ids];
  const next = ids.filter((id) => id !== from);
  next.splice(toIndex, 0, from);
  return next;
}

/** Moves one id up (-1) or down (+1). At an end it changes nothing. */
export function shiftId(ids: ReadonlyArray<string>, id: string, delta: -1 | 1): string[] {
  const index = ids.indexOf(id);
  const target = ids[index + delta];
  return index < 0 || target === undefined ? [...ids] : moveId(ids, id, target);
}

export function readRailOrder(defaultIds: ReadonlyArray<string>): string[] {
  try {
    const raw = window.localStorage.getItem(RAIL_ORDER_KEY);
    return orderIds(defaultIds, raw === null ? null : JSON.parse(raw));
  } catch {
    return [...defaultIds];
  }
}

export function writeRailOrder(ids: ReadonlyArray<string>): void {
  try {
    window.localStorage.setItem(RAIL_ORDER_KEY, JSON.stringify(ids));
  } catch {
    // Private window or blocked storage: the order lasts until the window closes.
  }
}
