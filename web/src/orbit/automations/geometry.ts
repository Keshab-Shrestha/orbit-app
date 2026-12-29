// Pure math of the canvas: node layout, links, zoom and fit. No React, no DOM.

export interface Point {
  readonly x: number;
  readonly y: number;
}
export interface Size {
  readonly width: number;
  readonly height: number;
}
/** Screen = world * k + (x, y). */
export interface Transform {
  readonly x: number;
  readonly y: number;
  readonly k: number;
}
export interface Rect extends Point, Size {}

export const NODE_W = 240;
export const NODE_H = 96;
export const NODE_GAP = 56;
export const ZIGZAG = 32;
export const ADD_SIZE = 48;
export const TRIGGER_ID = "trigger";
export const ADD_ID = "add";
export const MAX_STEPS = 8;

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2;
/** Below this zoom the text of a node gets hard to read, so fit stops here and the canvas pans. */
export const FIT_MIN_ZOOM = 0.8;
export const FIT_PADDING = 56;
const LINK_MIN_PULL = 40;
const LINK_MAX_PULL = 160;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Position of the node at `index` (0 is the trigger): a gentle zigzag from left to right. */
export function defaultPosition(index: number): Point {
  return { x: index * (NODE_W + NODE_GAP), y: index % 2 === 0 ? 0 : ZIGZAG };
}

/** Saved positions where they exist, the zigzag where they do not. `ids` starts with the trigger. */
export function resolveLayout(
  ids: ReadonlyArray<string>,
  saved: Readonly<Record<string, Point>>,
): Readonly<Record<string, Point>> {
  const out: Record<string, Point> = {};
  ids.forEach((id, index) => {
    const own = saved[id];
    out[id] = own ? { x: own.x, y: own.y } : defaultPosition(index);
  });
  return out;
}

/** Where the "+" node sits: right of the last node, centred on its height. */
export function addNodePosition(last: Point): Point {
  return { x: last.x + NODE_W + NODE_GAP / 2, y: last.y + (NODE_H - ADD_SIZE) / 2 };
}

export function nodeRect(position: Point): Rect {
  return { ...position, width: NODE_W, height: NODE_H };
}

export function boundsOf(rects: ReadonlyArray<Rect>): Rect {
  if (rects.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const minX = Math.min(...rects.map((r) => r.x));
  const minY = Math.min(...rects.map((r) => r.y));
  const maxX = Math.max(...rects.map((r) => r.x + r.width));
  const maxY = Math.max(...rects.map((r) => r.y + r.height));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export const outPort = (position: Point): Point => ({ x: position.x + NODE_W, y: position.y + NODE_H / 2 });
export const inPort = (position: Point): Point => ({ x: position.x, y: position.y + NODE_H / 2 });

/** A smooth cubic curve between two ports. The pull grows with the distance and stays in a range. */
export function linkPath(from: Point, to: Point): string {
  const pull = clamp(Math.abs(to.x - from.x) / 2, LINK_MIN_PULL, LINK_MAX_PULL);
  const f = (n: number) => Math.round(n * 10) / 10;
  return `M ${f(from.x)} ${f(from.y)} C ${f(from.x + pull)} ${f(from.y)}, ${f(to.x - pull)} ${f(to.y)}, ${f(to.x)} ${f(to.y)}`;
}

/** Points of an arrowhead that ends at `tip` and comes from the direction of `from`. */
export function arrowPoints(from: Point, tip: Point, size = 8): string {
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
  const wing = (turn: number): Point => ({
    x: tip.x - size * Math.cos(angle + turn),
    y: tip.y - size * Math.sin(angle + turn),
  });
  const a = wing(Math.PI / 7);
  const b = wing(-Math.PI / 7);
  const f = (n: number) => Math.round(n * 10) / 10;
  return `${f(tip.x)},${f(tip.y)} ${f(a.x)},${f(a.y)} ${f(b.x)},${f(b.y)}`;
}

export const clampZoom = (k: number): number => clamp(k, MIN_ZOOM, MAX_ZOOM);

/** Zoom by `factor` and keep the world point under the screen point (cx, cy) where it is. */
export function zoomAt(t: Transform, factor: number, cx: number, cy: number): Transform {
  const k = clampZoom(t.k * factor);
  const ratio = k / t.k;
  return { k, x: cx - (cx - t.x) * ratio, y: cy - (cy - t.y) * ratio };
}

export const panBy = (t: Transform, dx: number, dy: number): Transform => ({ ...t, x: t.x + dx, y: t.y + dy });

export const screenToWorld = (t: Transform, p: Point): Point => ({ x: (p.x - t.x) / t.k, y: (p.y - t.y) / t.k });

/** Zoom factor of a wheel event with ctrl or cmd held (a trackpad pinch sends the same). */
export const wheelZoomFactor = (deltaY: number): number => Math.exp(-deltaY * 0.01);

/**
 * Fit `bounds` into `view`, centred. The zoom never goes above 1 and never below `minZoom`:
 * when the content is wider than that, its left edge sits at the padding and the canvas pans.
 */
export function fitTransform(bounds: Rect, view: Size, padding = FIT_PADDING, minZoom = FIT_MIN_ZOOM): Transform {
  if (bounds.width === 0 || view.width === 0 || view.height === 0) return { x: 0, y: 0, k: 1 };
  const room = { width: Math.max(1, view.width - padding * 2), height: Math.max(1, view.height - padding * 2) };
  const k = clamp(Math.min(room.width / bounds.width, room.height / bounds.height, 1), minZoom, 1);
  const tooWide = bounds.width * k > room.width;
  const x = tooWide ? padding - bounds.x * k : (view.width - bounds.width * k) / 2 - bounds.x * k;
  const y = (view.height - bounds.height * k) / 2 - bounds.y * k;
  return { x, y, k };
}

/** The 100 % view: zoom 1, with the centre of the view kept where it is. */
export function resetZoom(t: Transform, view: Size): Transform {
  return zoomAt(t, 1 / t.k, view.width / 2, view.height / 2);
}

export const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);
export const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** How far to pan so that `rect` (world space) sits inside `view` with `margin`. Zero when it already does. */
export function revealDelta(rect: Rect, t: Transform, view: Size, margin = 24): Point {
  const axis = (start: number, length: number, offset: number, room: number) => {
    const low = start * t.k + offset;
    const high = (start + length) * t.k + offset;
    if (high - low > room - margin * 2) return margin - low;
    if (low < margin) return margin - low;
    if (high > room - margin) return room - margin - high;
    return 0;
  };
  return { x: axis(rect.x, rect.width, t.x, view.width), y: axis(rect.y, rect.height, t.y, view.height) };
}
