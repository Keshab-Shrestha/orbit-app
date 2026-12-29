// The dots of the memory orb as small star clusters, with the rules of the Obsidian graph view:
// linked dots are near each other, thin lines join them, and a dot under the pointer fades the rest.
// A colour is a group of linked dots, the same as on the flat map.
// A folder has one star for each note.
// A note has a bright core, and more stars when it has more text.
import type { GraphEdge, GraphKind, GraphModel } from "./brainModel";
import type { FolderDot } from "./folderGroups";
import { placeLabels } from "./mapForces";
import { byLinks, GROUP_COLORS, plainName, strongestLines, type Islands } from "./mapGroups";

export type Point = [number, number, number];
type Project = (place: Point) => OrbPoint | null;
/** A dot on the screen. `front` is 1 at the front of the orb and -1 at the back. */
export interface OrbPoint {
  readonly sx: number;
  readonly sy: number;
  readonly front: number;
}
export interface StarCluster {
  readonly id: string;
  readonly name: string;
  readonly tone: "folder" | GraphKind;
  /** The colour number of its group. */
  readonly group: number | undefined;
  readonly isNote: boolean;
  readonly stars: number;
  readonly radius: number;
}

/** The camera angles that put the open note in front. */
export const FRONT = { theta: 0.4, phi: 0.14 };
const SHELL = 1.7;
const GOLDEN = 2.39996323;
const RING = 12;
/** More stars than this look like a solid disc. */
const MAX_FOLDER_STARS = 400;
const NOTE_STARS = { least: 8, most: 90, letters: 14 };
const GLOW = 1.5;
const LABEL = 24;
const FONT = "500 12px -apple-system, BlinkMacSystemFont, sans-serif";

const STEPS = 140;
/** Pulls linked dots together on a unit sphere and pushes all dots apart. The same input gives the same places. */
function settle(places: Point[], links: ReadonlyArray<readonly [number, number]>, groups: ReadonlyArray<number | undefined>): Point[] {
  const count = places.length;
  const space = 4 / Math.sqrt(count);
  const degree = new Array<number>(count).fill(0);
  for (const [a, b] of links) {
    degree[a]!++;
    degree[b]!++;
  }
  let now = places;
  for (let step = 0; step < STEPS; step++) {
    const cool = 1 - step / STEPS;
    const moves = now.map((): Point => [0, 0, 0]);
    const push = (a: number, b: number, force: number, tie = 1) => {
      for (const k of [0, 1, 2] as const) {
        const d = (now[a]![k] - now[b]![k]) * force;
        moves[a]![k] += d / (tie === 1 ? 1 : degree[a]!);
        moves[b]![k] -= d / (tie === 1 ? 1 : degree[b]!);
      }
    };
    for (let a = 0; a < count; a++)
      for (let b = a + 1; b < count; b++) {
        const gap = Math.max(0.02, Math.hypot(now[a]![0] - now[b]![0], now[a]![1] - now[b]![1], now[a]![2] - now[b]![2]));
        const isSame = groups[a] !== undefined && groups[a] === groups[b];
        // Each group is an island: its dots are close, and the space around it is clear.
        const room = isSame ? space * 0.82 : space * 1.55;
        if (gap < room) push(a, b, 0.5 * (room / gap - 1));
        if (isSame) push(a, b, -0.08 * cool);
      }
    for (const [a, b] of links) push(a, b, -0.6 * cool, 0);
    now = now.map((from, i): Point => {
      const size = Math.hypot(...moves[i]!);
      const limit = size ? Math.min(size, 0.02 + 0.2 * cool) / size : 0;
      const to = from.map((v, k) => v + moves[i]![k as 0 | 1 | 2] * limit) as Point;
      const length = Math.hypot(...to) || 1;
      return [to[0] / length, to[1] / length, to[2] / length];
    });
  }
  return now;
}

/** Turns the sphere so that these places are in front. */
function faceFront(places: Point[], first: ReadonlyArray<number>, front: Point): Point[] {
  const busy = first.reduce<Point>((sum, i) => sum.map((v, k) => v + places[i]![k]!) as Point, [0, 0, 0]);
  const size = Math.hypot(...busy);
  if (size < 1e-6) return places;
  const from = busy.map((v) => v / size) as Point;
  const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  // Two mirrors make one turn: first through the middle direction, then through the front.
  const half = from.map((v, k) => v + front[k]!) as Point;
  const length = Math.hypot(...half);
  if (length < 1e-6) return places.map(([x, y, z]) => [-x, y, -z]);
  const middle = half.map((v) => v / length) as Point;
  const mirror = (p: Point, axis: Point) => p.map((v, k) => 2 * dot(p, axis) * axis[k]! - v) as Point;
  return places.map((p) => mirror(mirror(p, from), middle));
}

/** Places on the shell, with linked dots near each other. The open note is in front, with its linked notes in a ring around it. */
export function clusterPlaces(
  model: GraphModel,
  center: string | null,
  groups: ReadonlyMap<string, number> = new Map(),
  lines: ReadonlyArray<GraphEdge> = model.edges,
): Map<string, Point> {
  const { theta, phi } = FRONT;
  const out: Point = [Math.cos(phi) * Math.sin(theta), Math.sin(phi), Math.cos(phi) * Math.cos(theta)];
  const at = (id: string) => model.nodes.findIndex((node) => node.id === id);
  if (center === null || at(center) < 0) {
    const index = new Map(model.nodes.map(({ id }, i) => [id, i]));
    // The dots of a group start side by side.
    const order = model.nodes.map((_, i) => i).toSorted((a, b) => (groups.get(model.nodes[a]!.id) ?? 99) - (groups.get(model.nodes[b]!.id) ?? 99));
    const rank = new Map(order.map((at, i) => [at, i]));
    const start = model.nodes.map((_, at): Point => {
      const i = rank.get(at)!;
      const y = 1 - ((i + 0.5) / model.nodes.length) * 2;
      const r = Math.sqrt(1 - y * y);
      return [Math.cos(i * GOLDEN) * r, y, Math.sin(i * GOLDEN) * r];
    });
    const links = lines.flatMap(({ from, to }) => {
      const a = index.get(from), b = index.get(to);
      return a === undefined || b === undefined || a === b ? [] : [[a, b] as const];
    });
    // The largest group is in front. Without groups, the busiest side is.
    const largest = model.nodes.flatMap(({ id }, i) => (groups.get(id) === 0 ? [i] : []));
    const settled = faceFront(
      settle(start, links, model.nodes.map(({ id }) => groups.get(id))),
      largest.length ? largest : links.flat(),
      out,
    );
    return new Map(model.nodes.map(({ id }, i) => [id, settled[i]!.map((v) => v * SHELL) as Point]));
  }
  const right: Point = [Math.cos(theta), 0, -Math.sin(theta)];
  const up: Point = [-Math.sin(phi) * Math.sin(theta), Math.cos(phi), -Math.sin(phi) * Math.cos(theta)];
  const linked = model.nodes.filter(({ id }) => id !== center).toSorted((a, b) => (groups.get(a.id) ?? 99) - (groups.get(b.id) ?? 99));
  const places = new Map<string, Point>([[center, [out[0] * SHELL, out[1] * SHELL, out[2] * SHELL]]]);
  linked.forEach(({ id }, i) => {
    const turn = (i / linked.length) * Math.PI * 2 - Math.PI / 2;
    // More notes than one ring can name use two rings.
    const tilt = linked.length > RING && i % 2 ? 0.52 : 0.88;
    const axis = (k: 0 | 1 | 2) =>
      SHELL * (out[k] * Math.cos(tilt) + Math.sin(tilt) * (right[k] * Math.cos(turn) + up[k] * Math.sin(turn)));
    places.set(id, [axis(0), axis(1), axis(2)]);
  });
  return places;
}

export function starClusters(
  model: GraphModel,
  folders: ReadonlyMap<string, FolderDot> | undefined,
  center: string | null,
  groups: ReadonlyMap<string, number> = new Map(),
): StarCluster[] {
  const links = new Map<string, number>();
  for (const id of model.edges.flatMap(({ from, to }) => [from, to])) links.set(id, (links.get(id) ?? 0) + 1);
  const mostLinks = Math.max(1, ...links.values());
  // Fewer dots have more space, so their clusters are larger.
  const room = Math.min(30, Math.max(13, 190 / Math.sqrt(model.nodes.length)));
  const most = Math.max(1, ...[...(folders?.values() ?? [])].map(({ count }) => count));
  return model.nodes.map(({ id, title, kind, body }) => {
    const folder = folders?.get(id);
    if (folder)
      return {
        id, name: plainName(folder.name), tone: "folder", group: groups.get(id), isNote: false,
        stars: Math.min(MAX_FOLDER_STARS, folder.count),
        radius: 13 + 23 * Math.sqrt(folder.count / most),
      };
    const { least, most: limit, letters } = NOTE_STARS;
    const stars = Math.min(limit, least + Math.round(body.length / letters));
    const size = 0.62 + 0.5 * Math.sqrt((links.get(id) ?? 0) / mostLinks);
    return { id, name: title, tone: kind, group: kind === "note" ? groups.get(id) : undefined, isNote: true, stars, radius: id === center ? 42 : size * room };
  });
}

/** The size on the screen. Clusters at the back look farther away. */
export const clusterRadius = (cluster: StarCluster, point: OrbPoint): number =>
  cluster.radius * (0.55 + 0.45 * Math.max(0, (point.front + 1) / 2));

type Look = { glow: string; star: string; core: string };
const LOOKS: Record<"dark" | "light", Record<StarCluster["tone"], Look>> = {
  dark: {
    folder: { glow: "255,190,90", star: "#ffd58c", core: "#fff3d6" },
    note: { glow: "80,190,255", star: "#a5e3ff", core: "#ffffff" },
    fact: { glow: "255,150,90", star: "#ffbd94", core: "#fff1e6" },
    source: { glow: "255,190,90", star: "#ffd58c", core: "#fff3d6" },
    ghost: { glow: "160,175,200", star: "#b4bfd0", core: "#dfe5ee" },
  },
  light: {
    folder: { glow: "224,140,30", star: "#955403", core: "#6d3b00" },
    note: { glow: "40,140,230", star: "#0f63a8", core: "#083d6d" },
    fact: { glow: "230,100,40", star: "#ab4310", core: "#7c2c05" },
    source: { glow: "224,140,30", star: "#955403", core: "#6d3b00" },
    ghost: { glow: "110,125,150", star: "#66738a", core: "#434e61" },
  },
};

const rgb = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const blend = (hex: string, other: number, amount: number) =>
  `rgb(${rgb(hex).map((v) => Math.round(v + (other - v) * amount)).join(",")})`;
function lookOf({ tone, group }: StarCluster, dark: boolean): Look {
  const color = group === undefined ? undefined : GROUP_COLORS[dark ? "dark" : "light"][group];
  if (!color) return LOOKS[dark ? "dark" : "light"][tone === "folder" ? "ghost" : tone];
  // Stars are paler than the group on a dark page and deeper on a light page.
  return { glow: rgb(color).join(","), star: blend(color, dark ? 255 : 0, dark ? 0.35 : 0.12), core: blend(color, dark ? 255 : 0, dark ? 0.85 : 0.4) };
}

/** Always the same number for the same star, so a cluster does not change between frames. */
const chance = (seed: number) => {
  const value = Math.sin(seed * 12.9898) * 43758.5453;
  return value - Math.floor(value);
};

/** Each look is painted once. A frame then only copies pictures. */
const sprites = new Map<string, HTMLCanvasElement>();
const SPRITE_SCALE = 2;
const MAX_SPRITES = 500;
/** Above this zoom a picture is not sharp, and few clusters are in view. Then the stars are painted again. */
const SHARP_ZOOM = 1.4;
function sprite(cluster: StarCluster, isActive: boolean, dark: boolean): HTMLCanvasElement {
  const { stars, radius, isNote, tone, group } = cluster;
  const key = [tone, group, isActive, isNote, stars, radius.toFixed(1), dark].join();
  const ready = sprites.get(key);
  if (ready) return ready;
  const canvas = document.createElement("canvas");
  const half = Math.ceil(radius * GLOW + 2);
  canvas.width = canvas.height = half * 2 * SPRITE_SCALE;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(SPRITE_SCALE, SPRITE_SCALE);
  ctx.translate(half, half);
  paintCluster(ctx, cluster, isActive, dark);
  if (sprites.size >= MAX_SPRITES) sprites.clear();
  sprites.set(key, canvas);
  return canvas;
}

/** The flat map also uses this. A cluster has the same look in both views. */
export function drawCluster(ink: CanvasRenderingContext2D, cluster: StarCluster, x: number, y: number, scale: number, isActive: boolean, dark: boolean): void {
  if (scale > SHARP_ZOOM) {
    ink.save();
    ink.translate(x, y);
    ink.scale(scale, scale);
    paintCluster(ink, cluster, isActive, dark);
    ink.restore();
    return;
  }
  const picture = sprite(cluster, isActive, dark);
  const size = (picture.width / SPRITE_SCALE) * scale;
  ink.drawImage(picture, x - size / 2, y - size / 2, size, size);
}

function paintCluster(ctx: CanvasRenderingContext2D, cluster: StarCluster, isActive: boolean, dark: boolean): void {
  const { stars, radius, isNote } = cluster;
  const half = radius * GLOW;
  const alpha = ctx.globalAlpha;
  const look = lookOf(cluster, dark);
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, radius * GLOW);
  const light = (isActive ? 0.62 : 0.4) * (dark ? 1 : 0.7);
  glow.addColorStop(0, `rgba(${look.glow},${light})`);
  glow.addColorStop(0.45, `rgba(${look.glow},${light * 0.32})`);
  glow.addColorStop(1, `rgba(${look.glow},0)`);
  ctx.fillStyle = glow;
  ctx.fillRect(-half, -half, half * 2, half * 2);
  const core = isNote ? Math.max(2.4, radius * 0.17) : 0;
  const dot = isNote ? Math.max(0.6, radius * 0.032) : Math.max(0.8, Math.min(2, (radius / Math.sqrt(stars)) * 0.36));
  // Two passes: faint stars, then bright ones. A real cluster is dense in the middle and thin at the edge.
  for (const isBright of [false, true]) {
    ctx.fillStyle = isBright ? look.core : look.star;
    ctx.globalAlpha = alpha * (isBright ? 1 : 0.78);
    ctx.beginPath();
    for (let i = 0; i < stars; i++) {
      if (chance(i + 7) > 0.82 !== isBright) continue;
      const way = ((i + 0.5) / stars) ** 0.72;
      const r = (isNote ? core * 1.7 + (radius - core * 1.7) * way : radius * way) * (0.9 + 0.2 * chance(i + 300));
      const turn = i * GOLDEN + (chance(i + 90) - 0.5) * 0.7;
      const x = Math.cos(turn) * r;
      const y = Math.sin(turn) * r;
      const size = dot * (isBright ? 1.35 : 0.7 + 0.5 * chance(i + 40));
      ctx.moveTo(x + size, y);
      ctx.arc(x, y, size, 0, Math.PI * 2);
    }
    ctx.fill();
  }
  ctx.globalAlpha = alpha;
  if (core) {
    ctx.fillStyle = look.core;
    ctx.shadowColor = `rgb(${look.glow})`;
    ctx.shadowBlur = dark ? core * 3 : 0;
    ctx.beginPath();
    ctx.arc(0, 0, core, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
  }
}

const ARC_STEPS = 10;
/** A line follows the surface of the orb. A straight line would go through the middle and across other dots. */
function traceArc(ink: CanvasRenderingContext2D, a: Point, b: Point, project: Project): void {
  let isDown = false;
  for (let i = 0; i <= ARC_STEPS; i++) {
    const t = i / ARC_STEPS;
    const mixed = a.map((v, k) => v + (b[k]! - v) * t) as Point;
    const length = Math.hypot(...mixed) || 1;
    const point = project(mixed.map((v) => (v / length) * SHELL) as Point);
    // The part behind the orb stays hidden.
    if (!point || point.front < 0) {
      isDown = false;
      continue;
    }
    if (isDown) ink.lineTo(point.sx, point.sy);
    else ink.moveTo(point.sx, point.sy);
    isDown = true;
  }
}

/** The strongest lines at rest, in the colour of their group. An active dot shows all its lines. */
export function drawClusterLines(
  ink: CanvasRenderingContext2D,
  { rest, all }: { rest: readonly GraphEdge[]; all: readonly GraphEdge[] },
  clusters: ReadonlyMap<string, StarCluster>,
  places: ReadonlyMap<string, Point>,
  project: Project,
  { dark, active }: { dark: boolean; active: string | null },
): void {
  const trace = (edges: readonly GraphEdge[], style: string, width: number, alpha: number) => {
    ink.strokeStyle = style;
    ink.lineWidth = width;
    ink.globalAlpha = alpha;
    ink.beginPath();
    for (const { from, to } of edges) traceArc(ink, places.get(from)!, places.get(to)!, project);
    ink.stroke();
  };
  const paints = GROUP_COLORS[dark ? "dark" : "light"];
  const byStyle = new Map<number | undefined, GraphEdge[]>();
  for (const edge of rest) {
    const a = clusters.get(edge.from);
    const b = clusters.get(edge.to);
    if (!a || !b) continue;
    const group = a.group === b.group && a.group !== undefined && paints[a.group] ? a.group : undefined;
    byStyle.set(group, [...(byStyle.get(group) ?? []), edge]);
  }
  const fade = active === null ? 1 : 0.16;
  for (const [group, edges] of byStyle)
    trace(edges, group === undefined ? (dark ? "#c3c9d6" : "#4b5568") : paints[group]!, group === undefined ? 0.9 : 1.2, (group === undefined ? 0.2 : 0.55) * fade);
  const open = active === null ? undefined : clusters.get(active);
  if (open)
    trace(all.filter((edge) => (edge.from === active || edge.to === active) && clusters.has(edge.from) && clusters.has(edge.to)),
      `rgb(${lookOf(open, dark).glow})`, 1.5, 0.85);
  ink.globalAlpha = 1;
}

/** A dot at the back of the orb is only a small light. This makes the front easy to read. */
const BACK_LIGHT = 2;
export function drawStarClusters(
  ink: CanvasRenderingContext2D,
  clusters: readonly StarCluster[],
  points: ReadonlyMap<string, OrbPoint>,
  { dark, active, lit }: { dark: boolean; active: string | null; lit: ReadonlySet<string> },
): void {
  const items = clusters
    .flatMap((cluster) => {
      const point = points.get(cluster.id);
      return point ? [{ cluster, point, radius: clusterRadius(cluster, point), isLit: cluster.id === active || lit.has(cluster.id) }] : [];
    })
    .toSorted((a, b) => a.point.front - b.point.front);
  const isQuiet = lit.size > 0 || active !== null;
  for (const { cluster, point, radius, isLit } of items) {
    if (point.front < 0) {
      ink.globalAlpha = isLit ? 0.8 : isQuiet ? 0.1 : 0.32;
      ink.fillStyle = `rgb(${lookOf(cluster, dark).glow})`;
      ink.beginPath();
      ink.arc(point.sx, point.sy, isLit ? BACK_LIGHT * 1.6 : BACK_LIGHT, 0, Math.PI * 2);
      ink.fill();
      continue;
    }
    ink.globalAlpha = isLit ? 1 : (0.35 + 0.65 * Math.min(1, point.front * 1.6)) * (isQuiet ? 0.2 : 1);
    drawCluster(ink, cluster, point.sx, point.sy, radius / cluster.radius, cluster.id === active, dark);
  }
  const labels = items.flatMap(({ cluster, point, radius, isLit }) => {
    if (point.front < (isLit ? 0 : 0.3)) return [];
    const text = cluster.name;
    const weight = cluster.id === active ? 9 : isLit ? 8 : point.front * 2 + cluster.radius / 20;
    // Names near the edge fade, so the front of the orb is easy to read.
    const alpha = isLit ? 1 : Math.min(1, (point.front - 0.2) * 2.5) * (isQuiet ? 0.16 : 0.95);
    return [{ alpha, text, x: point.sx, y: point.sy + radius + 5, weight }];
  });
  drawNames(ink, labels, dark);
}

interface OrbName {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly weight: number;
  readonly alpha: number;
}
function drawNames(ink: CanvasRenderingContext2D, names: ReadonlyArray<OrbName>, dark: boolean): void {
  ink.textAlign = "center";
  ink.textBaseline = "top";
  ink.lineJoin = "round";
  ink.lineWidth = 3;
  ink.strokeStyle = dark ? "rgba(12,13,17,0.92)" : "rgba(255,255,255,0.94)";
  ink.fillStyle = dark ? "#f1f3f6" : "#1c222b";
  ink.font = FONT;
  const labels = names.map((name) => {
    const text = name.text.length > LABEL ? `${name.text.slice(0, LABEL - 1)}…` : name.text;
    return { ...name, text, width: ink.measureText(text).width + 6 };
  });
  for (const label of placeLabels(labels)) {
    ink.globalAlpha = label.alpha;
    ink.strokeText(label.text, label.x, label.y);
    ink.fillText(label.text, label.x, label.y);
  }
  ink.globalAlpha = 1;
}

/** The share of the orb that the notes cover. The rest is clear space between the folders. */
const NOTES_SHARE = 0.24;
export interface OrbIsland {
  readonly name: string | null;
  readonly place: Point;
  /** The lowest point of the island, for its name. */
  readonly foot: Point;
  readonly count: number;
}

/** Every note of a large library on the orb. Each folder is a round island with one dot for each note. */
export function islandPlaces(
  { list, lines }: Islands,
  degree: Readonly<Record<string, number>>,
): { readonly places: Map<string, Point>; readonly islands: OrbIsland[] } {
  const total = list.reduce((sum, { notes }) => sum + notes.length, 0);
  const nodes = list.map(({ id }) => ({ id, kind: "note" as const, title: "", body: "", updatedAt: null }));
  const groups = new Map(list.flatMap(({ id, group }) => (group === undefined ? [] : [[id, group] as const])));
  const centers = clusterPlaces({ nodes, edges: [...lines], byId: new Map() }, null, groups, strongestLines(lines));
  const places = new Map<string, Point>();
  const islands = list.map(({ id, name, notes }): OrbIsland => {
    const place = centers.get(id)!;
    const out = place.map((v) => v / SHELL) as Point;
    const flat = Math.hypot(out[0], out[2]) || 1;
    const right: Point = [out[2] / flat, 0, -out[0] / flat];
    const up: Point = [out[1] * right[2] - out[2] * right[1], out[2] * right[0] - out[0] * right[2], out[0] * right[1] - out[1] * right[0]];
    const spread = Math.sqrt((4 * NOTES_SHARE * notes.length) / Math.max(1, total));
    const spot = (tilt: number, turn: number) =>
      out.map((v, k) => SHELL * (v * Math.cos(tilt) + Math.sin(tilt) * (right[k as 0]! * Math.cos(turn) + up[k as 0]! * Math.sin(turn)))) as Point;
    byLinks(notes, degree).forEach((note, i) =>
      places.set(note, notes.length > 1 ? spot(spread * Math.sqrt((i + 0.5) / notes.length), i * GOLDEN) : place),
    );
    return { name, place, foot: spot(spread, -Math.PI / 2), count: notes.length };
  });
  return { places, islands };
}

export function drawIslandNames(
  ink: CanvasRenderingContext2D,
  islands: ReadonlyArray<OrbIsland>,
  project: Project,
  dark: boolean,
): void {
  const names = islands.flatMap(({ name, place, foot, count }): OrbName[] => {
    const middle = project(place);
    const low = project(foot);
    if (!name || !middle || !low || middle.front < 0.3) return [];
    const alpha = Math.min(1, (middle.front - 0.2) * 2.5) * 0.95;
    return [{ text: name, x: middle.sx, y: low.sy + 4, weight: middle.front * 2 + count / 500, alpha }];
  });
  drawNames(ink, names, dark);
}

/** The colour of a dot as numbers from 0 to 1, for the graphics card. */
export function groupTone(group: number | undefined, dark: boolean): readonly [number, number, number] | undefined {
  const color = group === undefined ? undefined : GROUP_COLORS[dark ? "dark" : "light"][group];
  if (!color) return undefined;
  const [red, green, blue] = rgb(color);
  return [red! / 255, green! / 255, blue! / 255];
}
