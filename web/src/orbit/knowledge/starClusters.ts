// The dots of the memory orb as small star clusters, with the rules of the Obsidian graph view:
// linked dots are near each other, thin lines join them, and a dot under the pointer fades the rest.
// A folder has one star for each note.
// A note has a bright core, and more stars when it has more text.
import type { GraphEdge, GraphKind, GraphModel } from "./brainModel";
import type { FolderDot } from "./folderGroups";
import { placeLabels } from "./mapForces";

type Point = [number, number, number];
/** A dot on the screen. `front` is 1 at the front of the orb and -1 at the back. */
export interface OrbPoint {
  readonly sx: number;
  readonly sy: number;
  readonly front: number;
}
export interface StarCluster {
  readonly id: string;
  readonly name: string;
  readonly tone: "folder" | "active" | GraphKind;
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

const STEPS = 140;
/** Pulls linked dots together on a unit sphere and pushes all dots apart. The same input gives the same places. */
function settle(places: Point[], links: ReadonlyArray<readonly [number, number]>): Point[] {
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
        if (gap < space) push(a, b, 0.5 * (space / gap - 1));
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

/** Turns the sphere so that its busiest side is in front. */
function faceFront(places: Point[], links: ReadonlyArray<readonly [number, number]>, front: Point): Point[] {
  const busy = links.flat().reduce<Point>((sum, i) => sum.map((v, k) => v + places[i]![k]!) as Point, [0, 0, 0]);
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
export function clusterPlaces(model: GraphModel, center: string | null): Map<string, Point> {
  const { theta, phi } = FRONT;
  const out: Point = [Math.cos(phi) * Math.sin(theta), Math.sin(phi), Math.cos(phi) * Math.cos(theta)];
  const at = (id: string) => model.nodes.findIndex((node) => node.id === id);
  if (center === null || at(center) < 0) {
    const index = new Map(model.nodes.map(({ id }, i) => [id, i]));
    const start = model.nodes.map((_, i): Point => {
      const y = 1 - ((i + 0.5) / model.nodes.length) * 2;
      const r = Math.sqrt(1 - y * y);
      return [Math.cos(i * GOLDEN) * r, y, Math.sin(i * GOLDEN) * r];
    });
    const links = model.edges.flatMap(({ from, to }) => {
      const a = index.get(from), b = index.get(to);
      return a === undefined || b === undefined || a === b ? [] : [[a, b] as const];
    });
    const settled = faceFront(settle(start, links), links, out);
    return new Map(model.nodes.map(({ id }, i) => [id, settled[i]!.map((v) => v * SHELL) as Point]));
  }
  const right: Point = [Math.cos(theta), 0, -Math.sin(theta)];
  const up: Point = [-Math.sin(phi) * Math.sin(theta), Math.cos(phi), -Math.sin(phi) * Math.cos(theta)];
  const linked = model.nodes.filter(({ id }) => id !== center);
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

/** The most lines for one dot at rest. A dot under the pointer shows all its lines. */
const REST_LINES = 3;
/** The lines to show at rest: all of them, or only the nearest ones in a graph with many lines. */
export function restLines(edges: ReadonlyArray<GraphEdge>, places: ReadonlyMap<string, Point>): GraphEdge[] {
  if (edges.length <= places.size * REST_LINES) return [...edges];
  const length = ({ from, to }: GraphEdge) => {
    const a = places.get(from), b = places.get(to);
    return a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : Infinity;
  };
  const used = new Map<string, number>();
  return edges
    .map((edge) => ({ edge, size: length(edge) }))
    .toSorted((a, b) => a.size - b.size)
    .flatMap(({ edge }) => {
      const from = used.get(edge.from) ?? 0, to = used.get(edge.to) ?? 0;
      if (from >= REST_LINES || to >= REST_LINES) return [];
      used.set(edge.from, from + 1);
      used.set(edge.to, to + 1);
      return [edge];
    });
}

export function starClusters(
  model: GraphModel,
  folders: ReadonlyMap<string, FolderDot> | undefined,
  center: string | null,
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
        id, name: folder.name, tone: "folder",
        stars: Math.min(MAX_FOLDER_STARS, folder.count),
        radius: 11 + 21 * Math.sqrt(folder.count / most),
      };
    const { least, most: limit, letters } = NOTE_STARS;
    const stars = Math.min(limit, least + Math.round(body.length / letters));
    const size = 0.62 + 0.5 * Math.sqrt((links.get(id) ?? 0) / mostLinks);
    return { id, name: title, tone: kind, stars, radius: id === center ? 42 : size * room };
  });
}

/** The size on the screen. Clusters at the back look farther away. */
export const clusterRadius = (cluster: StarCluster, point: OrbPoint): number =>
  cluster.radius * (0.55 + 0.45 * Math.max(0, (point.front + 1) / 2));

type Look = { glow: string; star: string; core: string };
const LOOKS: Record<"dark" | "light", Record<StarCluster["tone"], Look>> = {
  dark: {
    active: { glow: "150,125,255", star: "#cfc3ff", core: "#ffffff" },
    folder: { glow: "255,190,90", star: "#ffd58c", core: "#fff3d6" },
    note: { glow: "80,190,255", star: "#a5e3ff", core: "#ffffff" },
    fact: { glow: "255,150,90", star: "#ffbd94", core: "#fff1e6" },
    source: { glow: "255,190,90", star: "#ffd58c", core: "#fff3d6" },
    ghost: { glow: "160,175,200", star: "#b4bfd0", core: "#dfe5ee" },
  },
  light: {
    active: { glow: "125,90,235", star: "#5b3cc4", core: "#3d2399" },
    folder: { glow: "224,140,30", star: "#955403", core: "#6d3b00" },
    note: { glow: "40,140,230", star: "#0f63a8", core: "#083d6d" },
    fact: { glow: "230,100,40", star: "#ab4310", core: "#7c2c05" },
    source: { glow: "224,140,30", star: "#955403", core: "#6d3b00" },
    ghost: { glow: "110,125,150", star: "#66738a", core: "#434e61" },
  },
};

/** Each look is painted once. A frame then only copies pictures. */
const sprites = new Map<string, HTMLCanvasElement>();
const SPRITE_SCALE = 2;
const MAX_SPRITES = 500;
function sprite({ stars, radius }: StarCluster, tone: StarCluster["tone"], hasCore: boolean, dark: boolean): HTMLCanvasElement {
  const key = [tone, hasCore, stars, radius.toFixed(1), dark].join();
  const ready = sprites.get(key);
  if (ready) return ready;
  const canvas = document.createElement("canvas");
  const half = Math.ceil(radius * GLOW + 2);
  canvas.width = canvas.height = half * 2 * SPRITE_SCALE;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(SPRITE_SCALE, SPRITE_SCALE);
  ctx.translate(half, half);
  const look = LOOKS[dark ? "dark" : "light"][tone];
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, radius * GLOW);
  glow.addColorStop(0, `rgba(${look.glow},${tone === "active" ? 0.5 : dark ? 0.26 : 0.2})`);
  glow.addColorStop(1, `rgba(${look.glow},0)`);
  ctx.fillStyle = glow;
  ctx.fillRect(-half, -half, half * 2, half * 2);
  const isNote = hasCore;
  const core = isNote ? Math.max(2, radius * 0.15) : 0;
  const dot = isNote ? Math.max(0.62, radius * 0.034) : 0.95;
  ctx.fillStyle = look.star;
  ctx.beginPath();
  for (let i = 0; i < stars; i++) {
    const way = Math.sqrt((i + 0.5) / stars);
    const r = isNote ? core * 1.7 + (radius - core * 1.7) * way : radius * way;
    const x = Math.cos(i * GOLDEN) * r;
    const y = Math.sin(i * GOLDEN) * r;
    // Some stars are brighter, so the cluster does not look like a printed grid.
    const size = dot * (i % 5 === 0 ? 1.45 : i % 3 === 0 ? 0.8 : 1);
    ctx.moveTo(x + size, y);
    ctx.arc(x, y, size, 0, Math.PI * 2);
  }
  ctx.fill();
  if (core) {
    ctx.fillStyle = look.core;
    ctx.shadowColor = `rgb(${look.glow})`;
    ctx.shadowBlur = dark ? core * 3 : 0;
    ctx.beginPath();
    ctx.arc(0, 0, core, 0, Math.PI * 2);
    ctx.fill();
  }
  if (sprites.size >= MAX_SPRITES) sprites.clear();
  sprites.set(key, canvas);
  return canvas;
}

const LINE_STEPS = 4;
/** Thin grey lines at rest. The lines of the active dot are violet, and all other lines fade. */
export function drawClusterLines(
  ink: CanvasRenderingContext2D,
  { rest, all }: { rest: readonly GraphEdge[]; all: readonly GraphEdge[] },
  points: ReadonlyMap<string, OrbPoint>,
  { dark, active }: { dark: boolean; active: string | null },
): void {
  const trace = (edges: readonly GraphEdge[], style: string, width: number, alpha: number) => {
    ink.strokeStyle = style;
    ink.lineWidth = width;
    ink.globalAlpha = alpha;
    ink.beginPath();
    for (const { from, to } of edges) {
      const a = points.get(from)!, b = points.get(to)!;
      ink.moveTo(a.sx, a.sy);
      ink.lineTo(b.sx, b.sy);
    }
    ink.stroke();
  };
  const seen = ({ from, to }: GraphEdge) => points.has(from) && points.has(to);
  const depth = ({ from, to }: GraphEdge) => {
    const front = (points.get(from)!.front + points.get(to)!.front + 2) / 4;
    return Math.min(LINE_STEPS - 1, Math.floor(front * LINE_STEPS));
  };
  const shown = rest.filter(seen);
  for (let step = 0; step < LINE_STEPS; step++)
    trace(shown.filter((edge) => depth(edge) === step), dark ? "#c3c9d6" : "#4b5568", 1, (0.05 + 0.13 * step) * (active ? 0.22 : 1));
  if (active !== null) {
    const own = all.filter((edge) => (edge.from === active || edge.to === active) && seen(edge));
    trace(own.filter((edge) => !edge.similarity), dark ? "#a996ff" : "#6a47d6", 1.5, 0.9);
    trace(own.filter((edge) => edge.similarity), dark ? "#71f5dc" : "#007469", 1.5, 0.9);
  }
  ink.globalAlpha = 1;
}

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
  for (const { cluster, point, radius, isLit } of items) {
    ink.globalAlpha = isLit ? 1 : (point.front > 0 ? 0.55 + 0.45 * point.front : 0.16) * (lit.size || active ? 0.22 : 1);
    const tone = cluster.id === active ? "active" : cluster.tone;
    const picture = sprite(cluster, tone, cluster.tone !== "folder", dark);
    const size = (picture.width / SPRITE_SCALE) * (radius / cluster.radius);
    ink.drawImage(picture, point.sx - size / 2, point.sy - size / 2, size, size);
  }
  ink.font = "500 11px -apple-system, BlinkMacSystemFont, sans-serif";
  ink.textAlign = "center";
  ink.textBaseline = "top";
  ink.lineJoin = "round";
  ink.lineWidth = 3;
  ink.strokeStyle = dark ? "rgba(12,13,17,0.92)" : "rgba(255,255,255,0.94)";
  ink.fillStyle = dark ? "#f1f3f6" : "#1c222b";
  const labels = items.flatMap(({ cluster, point, radius, isLit }) => {
    if (!isLit && point.front < 0.15) return [];
    const text = cluster.name.length > LABEL ? `${cluster.name.slice(0, LABEL - 1)}…` : cluster.name;
    const weight = cluster.id === active ? 9 : isLit ? 8 : point.front + cluster.radius / 12;
    // Names near the edge fade, so the front of the orb is easy to read.
    const alpha = isLit ? 1 : Math.min(1, (point.front - 0.1) * 2) * (lit.size || active ? 0.2 : 0.92);
    return [{ alpha, text, x: point.sx, y: point.sy + radius + 4, width: ink.measureText(text).width + 6, weight }];
  });
  for (const label of placeLabels(labels)) {
    ink.globalAlpha = label.alpha;
    ink.strokeText(label.text, label.x, label.y);
    ink.fillText(label.text, label.x, label.y);
  }
  ink.globalAlpha = 1;
}
