// Draws the memory web on a canvas: lines, dots, stars and names.
import type { Transform } from "./forceLayout";
import { placeLabels } from "./mapForces";
import { GROUP_COLORS } from "./mapGroups";
import type { Globe } from "./webOrb";
import { LINE, type MemoryWebData } from "./webModel";

export interface WebScene {
  readonly web: MemoryWebData;
  /** [x, y, x, y, ...] for each dot of the map, or the ball of the orb. */
  readonly places: Float32Array | Globe;
  readonly titles: ReadonlyArray<string>;
  readonly isHidden: Uint8Array;
  /** Dots for notes that nobody wrote yet. */
  readonly isGhost: Uint8Array;
  readonly view: Transform;
  /** The zoom that shows the whole web. */
  readonly wholeZoom: number;
  readonly width: number;
  readonly height: number;
  readonly dark: boolean;
  readonly ink: string;
  /** The dots that light up, and how much the others dim, from 0 to 1. */
  readonly light: { readonly own: Uint8Array; readonly lit: Uint8Array } | null;
  readonly dim: number;
  readonly active: number;
  readonly selected: number;
  /** The place of each search match in the results. */
  readonly ranks: ReadonlyMap<number, number>;
  readonly showsFound: boolean;
  readonly names: "auto" | "always" | "focus";
}

const FONT = "-apple-system, BlinkMacSystemFont, sans-serif";
/** Notes show their names from this zoom. */
export const NAMES_ZOOM = 1.5;
/** The names around a star before the owner zooms in. More of them hide the star. */
const FEW_NAMES = 12;
const LONGEST = 24;
const LINES_IN_PATH = 400;
const EDGE_STEPS = 4;
/** The strength of the dots at the back of the ball. */
const BACK = 0.1;
const HIT = { dark: "#ffbf58", light: "#ad5c00" };
const MUTE = { dark: "#a1a1aa", light: "#8b8b94" };

/** A short name for the map. Many courses start with "Introduction to", which says nothing about them. */
export function shortName(name: string): string {
  const plain = name.replace(/^Introduction to (?=\S)/, "");
  return plain.length > LONGEST ? `${plain.slice(0, LONGEST - 1).trimEnd()}…` : plain;
}

const zoomOf = (view: Transform, whole: number) => Math.min(2.8, Math.max(0.8, Math.sqrt(view.k / whole)));
/** The size of a dot on the screen. */
export function dotRadius(web: MemoryWebData, i: number, view: Transform, whole: number): number {
  const star = web.stars[i - web.notes];
  const size = !star ? 1.05 + Math.sqrt(web.degree[i]!) * 0.38 : star.isSmall ? 2.3 : 4.2 + Math.sqrt(star.count) * 0.36;
  return size * zoomOf(view, whole);
}

/** The dots on the screen, to find the one under the pointer. */
export interface WebSpots {
  readonly x: Float32Array;
  readonly y: Float32Array;
}

export function drawWeb(ink: CanvasRenderingContext2D, scene: WebScene): WebSpots {
  const { web, places, isHidden, view, width, height, dark, light, dim, active, selected, ranks, showsFound } = scene;
  const theme = dark ? "dark" : "light";
  const colors = GROUP_COLORS[theme];
  const mute = MUTE[theme];
  const count = web.ids.length;
  const ball = places instanceof Float32Array ? null : places;
  const x = ball?.x ?? new Float32Array(count);
  const y = ball?.y ?? new Float32Array(count);
  if (places instanceof Float32Array)
    for (let i = 0; i < count; i++) {
      x[i] = places[2 * i]! * view.k + view.x;
      y[i] = places[2 * i + 1]! * view.k + view.y;
    }
  /** Dots and lines fade at the edge of the ball. A few steps keep the number of paths small. */
  const shade = (a: number, b = a) => (ball ? Math.ceil(((ball.front[a]! + ball.front[b]!) / 2) * EDGE_STEPS) / EDGE_STEPS : 1);
  /** The lines between folders cross the whole ball, so they are fainter there. */
  const across = ball ? 0.17 : 0.26;
  const isOut = (i: number) => x[i]! < -60 || y[i]! < -60 || x[i]! > width + 60 || y[i]! > height + 60;
  const paint = (i: number) => colors[web.group[i]!] ?? mute;
  const isLit = (i: number) => !light || light.lit[i] === 1;
  const fade = (from: number, to: number) => from + (to - from) * dim;

  // One path for each look. Many short paths draw faster than one long path.
  const paths = new Map<string, { color: string; alpha: number; line: number; pairs: number[] }>();
  const hot: number[] = [];
  const line = (color: string, alpha: number, thick: number, a: number, b: number) => {
    const key = `${color} ${alpha} ${thick}`;
    const path = paths.get(key);
    if (path) path.pairs.push(a, b);
    else paths.set(key, { color, alpha, line: thick, pairs: [a, b] });
  };
  const flush = () => {
    for (const { color, alpha, line: thick, pairs } of paths.values()) {
      ink.globalAlpha = alpha;
      ink.strokeStyle = color;
      ink.lineWidth = thick;
      for (let start = 0; start < pairs.length; start += 2 * LINES_IN_PATH) {
        ink.beginPath();
        for (let i = start; i < Math.min(pairs.length, start + 2 * LINES_IN_PATH); i += 2) {
          if (ball) {
            ball.trace(ink, pairs[i]!, pairs[i + 1]!);
            continue;
          }
          ink.moveTo(x[pairs[i]!]!, y[pairs[i]!]!);
          ink.lineTo(x[pairs[i + 1]!]!, y[pairs[i + 1]!]!);
        }
        ink.stroke();
      }
    }
    paths.clear();
  };
  for (let i = 0; i < web.from.length; i++) {
    const a = web.from[i]!;
    const b = web.to[i]!;
    const kind = web.kind[i]!;
    if (isHidden[a] || isHidden[b] || (kind === LINE.found && !showsFound)) continue;
    const beside = Math.max(x[a]!, x[b]!) < 0 || Math.max(y[a]!, y[b]!) < 0 || Math.min(x[a]!, x[b]!) > width || Math.min(y[a]!, y[b]!) > height;
    if (beside) continue;
    if (light && (light.own[a] || light.own[b])) {
      hot.push(i);
      continue;
    }
    const seen = shade(a, b);
    if (!seen) continue;
    const isInside = web.home[a] === web.home[b];
    if (kind === LINE.star) line(paint(a), seen * fade(0.13, 0.04), 0.45, a, b);
    else line(isInside ? paint(a) : mute, seen * fade(isInside ? 0.55 : across, 0.045), 0.7, a, b);
  }
  flush();
  const isNote = active >= 0 && active < web.notes;
  for (const i of hot) {
    const a = web.from[i]!;
    const b = web.to[i]!;
    const isInside = web.home[a] === web.home[b];
    const isStar = web.kind[i] === LINE.star;
    const strong = isNote ? 0.95 : isStar ? 0.42 : isInside ? 0.95 : 0.5;
    line(isInside ? paint(a) : scene.ink, fade(isStar ? 0.13 : 0.4, strong), isNote ? 1.8 : isStar ? 0.8 : 1.25, a, b);
  }
  flush();

  for (let i = 0; i < count; i++) {
    if (isHidden[i] || isOut(i)) continue;
    const star = web.stars[i - web.notes];
    const rank = ranks.get(i);
    const isStrong = i === active || i === selected || rank !== undefined;
    const r = Math.max(isStrong && !star ? 4 : 0, dotRadius(web, i, view, scene.wholeZoom));
    const seen = shade(i);
    const alpha = (seen || BACK) * (isLit(i) || isStrong ? 1 : fade(1, star && !star.isSmall ? 0.3 : 0.13));
    const color = rank === undefined ? paint(i) : HIT[theme];
    if (star && !star.isSmall && seen) {
      const glow = ink.createRadialGradient(x[i]!, y[i]!, 0, x[i]!, y[i]!, r * 3.6);
      glow.addColorStop(0, `${color}70`);
      glow.addColorStop(1, `${color}00`);
      ink.globalAlpha = alpha;
      ink.fillStyle = glow;
      ink.fillRect(x[i]! - r * 3.6, y[i]! - r * 3.6, r * 7.2, r * 7.2);
    }
    ink.globalAlpha = alpha;
    ink.beginPath();
    ink.arc(x[i]!, y[i]!, r, 0, Math.PI * 2);
    if (scene.isGhost[i]) {
      ink.strokeStyle = mute;
      ink.lineWidth = 1.2;
      ink.stroke();
    } else {
      ink.fillStyle = color;
      ink.fill();
    }
    if (star && !star.isSmall && seen) {
      ink.fillStyle = "#fff";
      ink.globalAlpha = alpha * 0.92;
      ink.beginPath();
      ink.arc(x[i]!, y[i]!, r * 0.42, 0, Math.PI * 2);
      ink.fill();
    }
    if ((i === selected || rank !== undefined) && seen) {
      ink.globalAlpha = 1;
      ink.strokeStyle = rank === undefined ? scene.ink : color;
      ink.lineWidth = 1.6;
      ink.beginPath();
      ink.arc(x[i]!, y[i]!, r + 4.5, 0, Math.PI * 2);
      ink.stroke();
    }
  }
  drawNames(ink, scene, x, y);
  ink.globalAlpha = 1;
  return { x, y };
}

const REACH = { star: 14, note: 7 };
/** The dot at a point of the screen, or -1. A star wins, because it is the way into its cluster. */
export function dotAt(web: MemoryWebData, dots: ReadonlyArray<number>, spots: WebSpots, view: Transform, whole: number, px: number, py: number): number {
  let found = -1;
  let best = Infinity;
  for (const i of dots) {
    const star = web.stars[i - web.notes];
    const least = star && !star.isSmall ? REACH.star : REACH.note;
    const distance = Math.hypot(spots.x[i]! - px, spots.y[i]! - py);
    if (distance > least && distance > dotRadius(web, i, view, whole) + 4) continue;
    const rank = star && !star.isSmall ? distance - 100 : distance;
    if (rank < best) {
      best = rank;
      found = i;
    }
  }
  return found;
}

interface Name {
  readonly text: string;
  readonly font: string;
  readonly x: number;
  readonly y: number;
  readonly above: number;
  readonly width: number;
  readonly weight: number;
  readonly alpha: number;
  /** The distance from the dot to a name beside it. */
  readonly side: number;
  readonly isLarge: boolean;
}

/** The hint of the map covers this height at the bottom. */
const HINT_HEIGHT = 46;

function drawNames(ink: CanvasRenderingContext2D, scene: WebScene, x: Float32Array, y: Float32Array): void {
  const { web, titles, isHidden, view, width, height, dark, light, dim, active, selected, ranks, names } = scene;
  const isNear = names === "always" || (names === "auto" && view.k >= NAMES_ZOOM);
  const isOpenStar = active >= web.notes;
  const few = new Set(
    light && isOpenStar && !isNear
      ? Array.from({ length: web.notes }, (_, i) => i)
          .filter((i) => light.own[i] && !isHidden[i])
          .sort((a, b) => web.degree[b]! - web.degree[a]!)
          .slice(0, FEW_NAMES)
      : [],
  );
  /** Stars that hold a dot that lights up keep a clear name. */
  const reached = new Set<number>();
  if (light) for (let i = 0; i < web.ids.length; i++) if (light.lit[i]) reached.add(web.home[i]!);

  const ball = scene.places instanceof Float32Array ? null : scene.places;
  const list: Name[] = [];
  for (let i = 0; i < web.ids.length; i++) {
    if (isHidden[i] || x[i]! < 0 || y[i]! < 0 || x[i]! > width || y[i]! > height) continue;
    const seen = ball ? ball.front[i]! : 1;
    if (seen < 0.5) continue;
    const star = web.stars[i - web.notes];
    const isLarge = star && !star.isSmall;
    const rank = ranks.get(i);
    const isStrong = i === active || i === selected || rank !== undefined;
    const isLinked = light !== null && active >= 0 && !isOpenStar && light.lit[i] === 1;
    if (!isStrong && !isLinked && !few.has(i) && !(isLarge ? names !== "focus" || reached.has(i) : isNear)) continue;
    const title = titles[i]!;
    const full = i === active || view.k >= NAMES_ZOOM;
    const text = `${rank === undefined ? "" : `#${rank} `}${full && title.length < 60 ? title : shortName(title)}`;
    const size = i === active ? 15 : isLarge ? 11.5 + Math.min(2.5, star.count / 60) : isStrong || isLinked ? 12 : 11;
    const font = `${isStrong || isLarge || isLinked ? 600 : 500} ${size}px ${FONT}`;
    ink.font = font;
    const r = dotRadius(web, i, view, scene.wholeZoom) + (i === selected ? 4 : 0);
    const isClear = !light || isStrong || isLinked || few.has(i) || (isLarge ? reached.has(i) : light.own[i] === 1);
    const isOwn = light !== null && light.own[i] === 1;
    const alpha = seen * (isClear ? (isLarge || isStrong || isLinked ? 1 : 0.86) : 1 + ((isLarge ? 0.3 : 0) - 1) * dim);
    if (alpha < 0.05) continue;
    const half = ink.measureText(text).width / 2 + 3;
    list.push({
      text,
      font,
      // The name of a star stays complete at the edge of the map.
      x: isLarge ? Math.max(half, Math.min(width - half, x[i]!)) : x[i]!,
      // The pointer covers the space below a dot, so the name of the active dot is above it.
      y: i === active ? y[i]! - r - size - 6 : y[i]! + r + 3,
      above: i === active ? y[i]! + r + 3 : y[i]! - r - size - 5,
      width: 2 * half,
      weight: (i === active ? 1e6 : isStrong ? 1e5 : isLinked ? 5e4 : isOwn && !isLarge ? 2e4 : isLarge ? 1e4 : 0) + (star?.count ?? web.degree[i]!),
      alpha,
      side: r + 5,
      isLarge: isLarge === true,
    });
  }
  // A name that has its place keeps it. The others try the space above their dot, and stars also try beside it.
  let all: Name[] = [];
  let rest = list;
  const spots: ReadonlyArray<(name: Name) => Name | null> = [
    (name) => name,
    (name) => ({ ...name, y: name.above }),
    (name) => (name.isLarge ? { ...name, x: name.x + name.side + name.width / 2, y: (name.y + name.above) / 2 } : null),
    (name) => (name.isLarge ? { ...name, x: name.x - name.side - name.width / 2, y: (name.y + name.above) / 2 } : null),
  ];
  for (const spot of spots) {
    const tries = new Map<Name, Name>();
    for (const name of rest) {
      const at = spot(name);
      const isInside = at && (!at.isLarge || (at.x - at.width / 2 >= 0 && at.x + at.width / 2 <= width));
      if (at && isInside && at.y > 0 && at.y < height - HINT_HEIGHT) tries.set({ ...at, weight: at.weight }, name);
    }
    const kept = new Set<Name>(placeLabels([...all.map((name) => ({ ...name, weight: name.weight + 1e9 })), ...tries.keys()]));
    const placed = new Set([...tries].flatMap(([at, name]) => (kept.has(at) ? [name] : [])));
    all = [...all, ...[...tries.keys()].filter((at) => kept.has(at))];
    rest = rest.filter((name) => !placed.has(name));
  }
  ink.textAlign = "center";
  ink.textBaseline = "top";
  ink.lineJoin = "round";
  ink.lineWidth = 3.5;
  ink.strokeStyle = dark ? "#121214" : "#fbfbfc";
  ink.fillStyle = scene.ink;
  for (const name of all) {
    ink.font = name.font;
    ink.globalAlpha = name.alpha;
    ink.strokeText(name.text, name.x, name.y);
    ink.fillText(name.text, name.x, name.y);
  }
}
