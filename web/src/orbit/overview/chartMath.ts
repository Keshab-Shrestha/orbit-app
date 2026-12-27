// Pure math for the hand-drawn SVG charts. No React, no DOM.

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Maps a value in `domain` to a value in `range`. A flat domain maps to the range start. */
export function linearScale(
  domain: readonly [number, number],
  range: readonly [number, number],
): (value: number) => number {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  if (d1 === d0) return () => r0;
  return (value) => r0 + ((value - d0) / (d1 - d0)) * (r1 - r0);
}

/** Rounds a maximum up to 1, 2, 2.5, 5 or 10 times a power of ten (all split evenly in 5). Zero and below give 1. */
export function niceMax(max: number): number {
  if (!Number.isFinite(max) || max <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(max));
  const unit = max / power;
  const step = unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 ? 2.5 : unit <= 5 ? 5 : 10;
  return step * power;
}

/** `count + 1` evenly spaced tick values from 0 to `max`. */
export function ticks(max: number, count: number): ReadonlyArray<number> {
  const parts = Math.max(1, Math.floor(count));
  return Array.from({ length: parts + 1 }, (_, index) => (max * index) / parts);
}

export interface PlotBox {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** Points of a series, spread over the plot area. Values run from 0 to `max`. */
export function seriesPoints(
  values: ReadonlyArray<number>,
  box: PlotBox,
  max: number,
): ReadonlyArray<Point> {
  const x = linearScale([0, Math.max(1, values.length - 1)], [box.left, box.width - box.right]);
  const y = linearScale([0, max], [box.height - box.bottom, box.top]);
  return values.map((value, index) => ({ x: x(index), y: y(value) }));
}

const fix = (n: number) => String(Math.round(n * 100) / 100);

export function linePath(points: ReadonlyArray<Point>): string {
  return points.map((p, i) => `${i === 0 ? "M" : "L"}${fix(p.x)} ${fix(p.y)}`).join(" ");
}

/** The line closed down to `baseY`, for a filled area. Empty for no points. */
export function areaPath(points: ReadonlyArray<Point>, baseY: number): string {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return "";
  return `${linePath(points)} L${fix(last.x)} ${fix(baseY)} L${fix(first.x)} ${fix(baseY)} Z`;
}

export interface DonutArc {
  readonly label: string;
  readonly value: number;
  /** Share of the total, 0 to 1. */
  readonly share: number;
  readonly path: string;
}

const polar = (cx: number, cy: number, r: number, turn: number): Point => ({
  x: cx + r * Math.sin(turn * 2 * Math.PI),
  y: cy - r * Math.cos(turn * 2 * Math.PI),
});

/** Ring segments. Parts with no value are dropped. A full ring is drawn a hair short so it renders. */
export function donutArcs(
  parts: ReadonlyArray<{ readonly label: string; readonly value: number }>,
  cx: number,
  cy: number,
  outer: number,
  inner: number,
): ReadonlyArray<DonutArc> {
  const total = parts.reduce((sum, part) => sum + Math.max(0, part.value), 0);
  if (total <= 0) return [];
  let start = 0;
  const arcs: DonutArc[] = [];
  for (const part of parts) {
    if (part.value <= 0) continue;
    const share = part.value / total;
    const end = start + Math.min(share, 0.9999);
    const large = end - start > 0.5 ? 1 : 0;
    const a = polar(cx, cy, outer, start);
    const b = polar(cx, cy, outer, end);
    const c = polar(cx, cy, inner, end);
    const d = polar(cx, cy, inner, start);
    const path = [
      `M${fix(a.x)} ${fix(a.y)}`,
      `A${outer} ${outer} 0 ${large} 1 ${fix(b.x)} ${fix(b.y)}`,
      `L${fix(c.x)} ${fix(c.y)}`,
      `A${inner} ${inner} 0 ${large} 0 ${fix(d.x)} ${fix(d.y)}`,
      "Z",
    ].join(" ");
    arcs.push({ label: part.label, value: part.value, share, path });
    start += share;
  }
  return arcs;
}

/** Heat level 0 to 4 for a count. Zero is always 0; any other value is at least 1. */
export function heatLevel(value: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (value <= 0 || max <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((value / max) * 4))) as 1 | 2 | 3 | 4;
}
