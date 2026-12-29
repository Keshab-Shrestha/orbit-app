// The places of the dots on the flat map. Each group of linked dots is an island with clear space around it. Pure.
import type { Point } from "./forceLayout";
export type { Point };
import { byLinks, NAMED_DOTS, type Islands } from "./mapGroups";
import { MAP_RADIUS } from "./roundMap";

export interface DotBox {
  readonly id: string;
  readonly radius: number;
  /** The width of the name below the dot. */
  readonly width: number;
  readonly group: number | undefined;
}
export interface MapLine {
  readonly from: string;
  readonly to: string;
  readonly weight?: number;
}
interface Size {
  readonly width: number;
  readonly height: number;
}
type Link = readonly [number, number, number];

const GOLDEN = Math.PI * (3 - Math.sqrt(5));
/** The height of a name with the space around it. */
const NAME_HEIGHT = 20;
const DOT_MARGIN = 6;
/** The clear space between two islands. */
const ISLAND_MARGIN = 26;
const PASSES = 200;
const PULLS = 60;
const SHAPES = [0.7, 1, 1.5];
const TURNS = 6;

interface Room {
  readonly margin: number;
  /** A wide map moves boxes to the side more easily than up or down. */
  readonly aspect?: number;
  readonly passes?: number;
  readonly holdFirst?: boolean;
}
/** Moves boxes apart, by the shorter way, until none covers another. The first box can stay where it is. */
function separate(sizes: ReadonlyArray<Size>, places: ReadonlyArray<Point>, { margin, aspect = 1, passes = PASSES, holdFirst = false }: Room): Point[] {
  const now = places.map(({ x, y }) => ({ x, y }));
  for (let pass = 0; pass < passes; pass++) {
    let moved = false;
    for (let i = 0; i < sizes.length; i++)
      for (let j = i + 1; j < sizes.length; j++) {
        const dx = now[j]!.x - now[i]!.x || 0.01;
        const dy = now[j]!.y - now[i]!.y || 0.01;
        const overX = (sizes[i]!.width + sizes[j]!.width) / 2 + margin - Math.abs(dx);
        const overY = (sizes[i]!.height + sizes[j]!.height) / 2 + margin - Math.abs(dy);
        if (overX <= 0.01 || overY <= 0.01) continue;
        moved = true;
        const axis = overX < overY * aspect ? "x" : "y";
        const push = axis === "x" ? Math.sign(dx) * overX : Math.sign(dy) * overY;
        const isHeld = holdFirst && i === 0;
        if (!isHeld) now[i]![axis] -= push / 2;
        now[j]![axis] += isHeld ? push : push / 2;
      }
    if (!moved) break;
  }
  return now;
}

/** Linked items near each other in a space where each item needs about one unit. */
function relax(count: number, links: ReadonlyArray<Link>): Point[] {
  if (count > NAMED_DOTS) return Array.from({ length: count }, (_, i) => spiral(i, 1));
  let now = Array.from({ length: count }, (_, i): Point => {
    const r = 0.8 * Math.sqrt(i + 0.5);
    return { x: Math.cos(i * GOLDEN) * r, y: Math.sin(i * GOLDEN) * r };
  });
  const steps = 220;
  for (let step = 0; step < steps; step++) {
    const heat = 0.6 * (1 - step / steps) + 0.01;
    const moves = now.map(() => ({ x: 0, y: 0 }));
    const push = (a: number, b: number, force: number) => {
      const dx = (now[a]!.x - now[b]!.x) * force;
      const dy = (now[a]!.y - now[b]!.y) * force;
      moves[a]!.x += dx;
      moves[a]!.y += dy;
      moves[b]!.x -= dx;
      moves[b]!.y -= dy;
    };
    for (let a = 0; a < count; a++)
      for (let b = a + 1; b < count; b++) {
        const squared = (now[a]!.x - now[b]!.x) ** 2 + (now[a]!.y - now[b]!.y) ** 2;
        push(a, b, 1.1 / Math.max(0.05, squared));
      }
    for (const [a, b, weight] of links) push(a, b, -weight * Math.min(3, Math.hypot(now[a]!.x - now[b]!.x, now[a]!.y - now[b]!.y)));
    now = now.map((p, i) => {
      const x = moves[i]!.x - p.x * 0.25;
      const y = moves[i]!.y - p.y * 0.25;
      const size = Math.hypot(x, y) || 1;
      const move = Math.min(size * 0.3, heat) / size;
      return { x: p.x + x * move, y: p.y + y * move };
    });
  }
  return now;
}

/** Places boxes near their linked boxes, then pulls them in until they fill a shape with this aspect. */
function pack(sizes: ReadonlyArray<Size>, relaxed: ReadonlyArray<Point>, aspect: number, margin: number): Point[] {
  const area = sizes.reduce((sum, { width, height }) => sum + (width + margin) * (height + margin), 0);
  const unit = Math.sqrt(area / sizes.length / aspect) * 1.15;
  // Too many boxes to compare each pair: a spiral has space for each of them.
  if (sizes.length > NAMED_DOTS) return sizes.map((_, i) => spiral(i, unit * 0.62));
  const start = relaxed.map(({ x, y }) => ({ x: x * unit * aspect, y: y * unit }));
  return compact(sizes, start, aspect, margin);
}

const spiral = (i: number, step: number): Point => ({
  x: Math.cos(i * GOLDEN) * step * Math.sqrt(i),
  y: Math.sin(i * GOLDEN) * step * Math.sqrt(i),
});

/** Moves boxes apart and then together. They keep their places relative to each other. */
function compact(sizes: ReadonlyArray<Size>, start: ReadonlyArray<Point>, aspect: number, margin: number): Point[] {
  if (sizes.length > NAMED_DOTS) return [...start];
  let now = separate(sizes, start, { margin, aspect, passes: 30 });
  // Pull in the side that is too long for the window. The boxes then fill its shape without large holes.
  for (let i = 0; i < PULLS; i++) {
    const pull = 0.09 * (1 - i / PULLS);
    const { width, height, x: cx, y: cy } = bounds(sizes, now);
    const isWide = width / height > aspect;
    const pullX = isWide ? pull : pull * 0.15;
    const pullY = isWide ? pull * 0.15 : pull;
    const closer = now.map(({ x, y }) => ({ x: x - (x - cx) * pullX, y: y - (y - cy) * pullY }));
    now = separate(sizes, closer, { margin, aspect, passes: 6 });
  }
  return separate(sizes, now, { margin, aspect });
}

function bounds(sizes: ReadonlyArray<Size>, places: ReadonlyArray<Point>) {
  const left = Math.min(...places.map((p, i) => p.x - sizes[i]!.width / 2));
  const right = Math.max(...places.map((p, i) => p.x + sizes[i]!.width / 2));
  const top = Math.min(...places.map((p, i) => p.y - sizes[i]!.height / 2));
  const bottom = Math.max(...places.map((p, i) => p.y + sizes[i]!.height / 2));
  return { width: right - left, height: bottom - top, x: (left + right) / 2, y: (top + bottom) / 2 };
}

const aspectOf = (area: Size) => Math.max(0.6, Math.min(2.4, area.width / area.height));

/** Islands have different sizes, so no rule fills the window. Tries some shapes and turns, and keeps the largest map. */
function arrange(outer: ReadonlyArray<Size>, links: ReadonlyArray<Link>, area: Size) {
  const relaxed = relax(outer.length, links);
  let best: { centers: Point[]; whole: ReturnType<typeof bounds>; scale: number } | null = null;
  for (const shape of outer.length > NAMED_DOTS ? [1] : SHAPES)
    for (let turn = 0; turn < TURNS; turn++) {
      const angle = (Math.PI * turn) / TURNS;
      const turned = relaxed.map(({ x, y }) => ({
        x: x * Math.cos(angle) - y * Math.sin(angle),
        y: x * Math.sin(angle) + y * Math.cos(angle),
      }));
      const centers = pack(outer, turned, aspectOf(area) * shape, ISLAND_MARGIN);
      const whole = bounds(outer, centers);
      const scale = Math.min(area.width / whole.width, area.height / whole.height);
      if (!best || scale > best.scale) best = { centers, whole, scale };
    }
  return best!;
}

/** The dot and the name below it. */
const boxSize = ({ radius, width }: DotBox): Size => ({ width: Math.max(width, 2 * radius), height: 2 * radius + NAME_HEIGHT });
const toBox = ({ x, y }: Point): Point => ({ x, y: y + NAME_HEIGHT / 2 });
const toDot = ({ x, y }: Point): Point => ({ x, y: y - NAME_HEIGHT / 2 });

/** All folders, or the notes of one folder. The same input gives the same places. */
export function groupMap(
  boxes: ReadonlyArray<DotBox>,
  lines: ReadonlyArray<MapLine>,
  area: Size,
  known?: ReadonlyMap<string, Point>,
): Map<string, Point> {
  if (!boxes.length) return new Map();
  const sizes = boxes.map(boxSize);
  if (known && boxes.some(({ id }) => known.has(id))) {
    // The dots that the owner knows stay. A new dot starts next to a linked dot.
    const start = boxes.map(({ id }, i) => {
      if (known.has(id)) return known.get(id)!;
      const line = lines.find(({ from, to }) => (from === id && known.has(to)) || (to === id && known.has(from)));
      const other = (line && known.get(line.from === id ? line.to : line.from)) ?? { x: MAP_RADIUS, y: MAP_RADIUS };
      return { x: other.x + Math.cos(i * GOLDEN) * 40, y: other.y + Math.sin(i * GOLDEN) * 40 };
    });
    const moved = separate(sizes, start.map(toBox), { margin: DOT_MARGIN }).map(toDot);
    return new Map(boxes.map(({ id }, i) => [id, moved[i]!]));
  }

  const heaviest = Math.max(1e-9, ...lines.map(({ weight }) => weight ?? 1));
  const strength = ({ weight }: MapLine) => 0.35 + 0.65 * ((weight ?? 1) / heaviest);
  const members = new Map<string, number[]>();
  boxes.forEach(({ id, group }, i) => {
    const key = group === undefined ? `dot:${id}` : `group:${group}`;
    members.set(key, [...(members.get(key) ?? []), i]);
  });
  const mean = bounds(sizes, sizes.map(() => ({ x: 0, y: 0 })));
  const dotAspect = Math.max(1, Math.min(2.2, mean.width / mean.height));

  const islandOf = new Map<string, number>();
  const islands = [...members.values()].map((inside, island) => {
    const at = new Map(inside.map((i, place) => [boxes[i]!.id, place]));
    for (const id of at.keys()) islandOf.set(id, island);
    const links = lines.flatMap((line): Link[] => {
      const a = at.get(line.from);
      const b = at.get(line.to);
      return a === undefined || b === undefined || a === b ? [] : [[a, b, strength(line)]];
    });
    const own = inside.map((i) => sizes[i]!);
    const places = pack(own, relax(own.length, links), dotAspect, DOT_MARGIN);
    return { inside, places, box: bounds(own, places) };
  });
  const between = new Map<string, number>();
  for (const line of lines) {
    const a = islandOf.get(line.from);
    const b = islandOf.get(line.to);
    if (a === undefined || b === undefined || a === b) continue;
    const key = a < b ? `${a} ${b}` : `${b} ${a}`;
    between.set(key, (between.get(key) ?? 0) + strength(line));
  }
  const most = Math.max(1e-9, ...between.values());
  const outer = islands.map(({ box }) => box);
  const { centers, whole } = arrange(
    outer,
    [...between].map(([key, weight]): Link => {
      const [a, b] = key.split(" ").map(Number);
      return [a!, b!, 0.1 + 0.4 * (weight / most)];
    }),
    area,
  );
  const result = new Map<string, Point>();
  islands.forEach(({ inside, places, box }, island) =>
    inside.forEach((i, place) => {
      const dot = toDot(places[place]!);
      result.set(boxes[i]!.id, {
        x: MAP_RADIUS + centers[island]!.x - whole.x + dot.x - box.x,
        y: MAP_RADIUS + centers[island]!.y - whole.y + dot.y - box.y,
      });
    }),
  );
  return result;
}

const RING_MAX = 14;
const byGroup = (a: { readonly group: number | undefined }, b: { readonly group: number | undefined }) =>
  (a.group ?? Infinity) === (b.group ?? Infinity) ? 0 : (a.group ?? Infinity) - (b.group ?? Infinity);

/** The open note in the center. Its linked notes are around it, group after group, in one or two rings. */
export function noteMap(boxes: ReadonlyArray<DotBox>, area: Size): Map<string, Point> {
  const [center, ...around] = boxes;
  if (!center) return new Map();
  const ordered = [center, ...around.toSorted(byGroup)];
  const count = around.length;
  const size = Math.min(1, 0.6 + count / 40);
  const places = ordered.map((_, i) => {
    if (!i) return { x: 0, y: 0 };
    const turn = (2 * Math.PI * (i - 1)) / count - Math.PI / 2;
    const ring = count > RING_MAX && i % 2 ? 0.58 : 1;
    return { x: (Math.cos(turn) * area.width * size * ring) / 2.3, y: (Math.sin(turn) * area.height * size * ring) / 2.1 };
  });
  const moved = separate(ordered.map(boxSize), places.map(toBox), { margin: DOT_MARGIN, holdFirst: true }).map(toDot);
  return new Map(ordered.map(({ id }, i) => [id, { x: moved[i]!.x + MAP_RADIUS, y: moved[i]!.y + MAP_RADIUS }]));
}

/** The share of the map that the notes take. Names and clear space take the rest. */
const NOTES_SHARE = 0.34;
const NAME_LETTER = 6.6;
export interface IslandPlace extends Point {
  readonly id: string;
  readonly name: string | null;
  readonly group: number | undefined;
  readonly radius: number;
}

/** Every note of a large library. Each folder is a round island with one dot for each note. */
export function islandMap(
  { list, lines }: Islands,
  degree: Readonly<Record<string, number>>,
  area: Size,
): { readonly points: Map<string, Point>; readonly places: IslandPlace[]; readonly gap: number } {
  const total = list.reduce((sum, { notes }) => sum + notes.length, 0);
  const step = Math.sqrt((NOTES_SHARE * area.width * area.height) / (Math.PI * Math.max(1, total)));
  const boxes = list.map(({ id, name, group, notes }): DotBox => ({
    id,
    group,
    radius: step * Math.sqrt(notes.length) + 3,
    width: (name?.length ?? 0) * NAME_LETTER,
  }));
  const centers = groupMap(boxes, lines, area);
  const points = new Map<string, Point>();
  const places = list.map(({ id, name, group, notes }, i): IslandPlace => {
    const { x, y } = centers.get(id)!;
    byLinks(notes, degree).forEach((note, at) => {
      const reach = notes.length > 1 ? step * Math.sqrt(at + 0.5) : 0;
      points.set(note, { x: x + Math.cos(at * GOLDEN) * reach, y: y + Math.sin(at * GOLDEN) * reach });
    });
    return { id, name, group, x, y, radius: boxes[i]!.radius };
  });
  return { points, places, gap: step * 1.4 };
}
