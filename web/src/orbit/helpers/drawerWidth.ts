// ADR-152. The width of a right panel (Modal variant "drawer"). The owner drags the left edge, uses the arrow keys, or expands it.
// The width is kept per panel kind in local storage. A failed read or write changes nothing: the panel then uses its default width.

export const DRAWER_MIN_WIDTH = 360;
/** The space that stays free beside a panel, so the page behind it stays visible and a click there closes the panel. */
export const DRAWER_GUTTER = 48;
export const DRAWER_STEP = 24;

export type DrawerKind = "default" | "wide";

export const DRAWER_DEFAULT_WIDTH: Readonly<Record<DrawerKind, number>> = { default: 560, wide: 880 };

const storageKey = (kind: DrawerKind) => `orbit:drawer-width:${kind}`;

/** Keeps a width between the minimum and the room that the window gives. A window narrower than the minimum wins. */
export function clampDrawerWidth(width: number, viewport: number): number {
  const max = Math.max(viewport - DRAWER_GUTTER, 0);
  const min = Math.min(DRAWER_MIN_WIDTH, max);
  if (!Number.isFinite(width)) return Math.min(Math.max(DRAWER_DEFAULT_WIDTH.default, min), max);
  return Math.min(Math.max(Math.round(width), min), max);
}

/** The width of a panel that the pointer drags: the panel sticks to the right edge, so the width is the distance from the pointer. */
export const widthFromPointer = (pointerX: number, viewport: number): number => clampDrawerWidth(viewport - pointerX, viewport);

export function readDrawerWidth(kind: DrawerKind): number {
  try {
    const raw = window.localStorage.getItem(storageKey(kind));
    const parsed = raw === null ? Number.NaN : Number(raw);
    return Number.isFinite(parsed) ? parsed : DRAWER_DEFAULT_WIDTH[kind];
  } catch {
    return DRAWER_DEFAULT_WIDTH[kind];
  }
}

export function writeDrawerWidth(kind: DrawerKind, width: number): void {
  try {
    window.localStorage.setItem(storageKey(kind), String(Math.round(width)));
  } catch {
    // Storage can be blocked. The width then lasts until the panel closes.
  }
}
