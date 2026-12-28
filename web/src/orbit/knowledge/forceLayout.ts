// A small force layout (Fruchterman and Reingold) and the view maths of the Brain graph.
// Pure and deterministic: the same ids, edges and seed give the same points.
export interface Point {
  readonly x: number;
  readonly y: number;
}
export interface LayoutEdge {
  readonly from: string;
  readonly to: string;
}
export interface LayoutOptions {
  readonly width: number;
  readonly height: number;
  readonly seed?: number;
  readonly iterations?: number;
  /** Start points of nodes that already have a place. New nodes start on a circle. */
  readonly initial?: Readonly<Record<string, Point>>;
}

const DEFAULT_SEED = 7;
const DEFAULT_ITERATIONS = 260;
const GRAVITY = 0.15;
const LOOSE_GRAVITY = 5;

/** mulberry32: a tiny seeded random number generator. Returns numbers in [0, 1). */
export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function layoutGraph(
  ids: ReadonlyArray<string>,
  edges: ReadonlyArray<LayoutEdge>,
  options: LayoutOptions,
): Record<string, Point> {
  const { width, height } = options;
  const count = ids.length;
  if (count === 0) return {};
  const centre = { x: width / 2, y: height / 2 };
  if (count === 1) return { [ids[0] as string]: centre };

  const rng = createRng(options.seed ?? DEFAULT_SEED);
  const radius = Math.min(width, height) / 3;
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  const index = new Map(ids.map((id, at) => [id, at]));
  ids.forEach((id, at) => {
    const known = options.initial?.[id];
    const angle = (at / count) * Math.PI * 2 + rng() * 0.5;
    xs[at] = known ? known.x : centre.x + Math.cos(angle) * radius * (0.6 + rng() * 0.4);
    ys[at] = known ? known.y : centre.y + Math.sin(angle) * radius * (0.6 + rng() * 0.4);
  });
  const pairs = edges.flatMap((edge) => {
    const a = index.get(edge.from);
    const b = index.get(edge.to);
    return a === undefined || b === undefined || a === b ? [] : [[a, b] as const];
  });

  const linked = new Uint8Array(count);
  for (const [a, b] of pairs) {
    linked[a] = 1;
    linked[b] = 1;
  }
  const k = 0.65 * Math.min(width, height) / Math.sqrt(count);
  const iterations = options.iterations ?? DEFAULT_ITERATIONS;
  const dx = new Float64Array(count);
  const dy = new Float64Array(count);
  // Sample repulsion on large maps, changing the sample each pass. Every actual
  // connection still pulls on both endpoints, even in a very large import.
  const stride = count > 512 ? Math.ceil(count / 128) : 1;
  for (let step = 0; step < iterations; step += 1) {
    const temperature = (Math.min(width, height) / 8) * (1 - step / iterations) + 0.05;
    dx.fill(0);
    dy.fill(0);
    for (let a = 0; a < count; a += 1) {
      const offset = stride === 1 ? 0 : Math.floor(rng() * stride);
      for (let b = a + 1 + offset; b < count; b += stride) {
        let vx = (xs[a] as number) - (xs[b] as number);
        let vy = (ys[a] as number) - (ys[b] as number);
        let dist = Math.hypot(vx, vy);
        if (dist < 0.01) {
          vx = rng() - 0.5;
          vy = rng() - 0.5;
          dist = Math.hypot(vx, vy) || 0.01;
        }
        const push = (stride * 0.5 * k * k) / dist / dist;
        dx[a] = (dx[a] as number) + vx * push;
        dy[a] = (dy[a] as number) + vy * push;
        dx[b] = (dx[b] as number) - vx * push;
        dy[b] = (dy[b] as number) - vy * push;
      }
    }
    for (const [a, b] of pairs) {
      const vx = (xs[a] as number) - (xs[b] as number);
      const vy = (ys[a] as number) - (ys[b] as number);
      const dist = Math.hypot(vx, vy) || 0.01;
      const pull = dist / k;
      dx[a] = (dx[a] as number) - vx * pull;
      dy[a] = (dy[a] as number) - vy * pull;
      dx[b] = (dx[b] as number) + vx * pull;
      dy[b] = (dy[b] as number) + vy * pull;
    }
    for (let at = 0; at < count; at += 1) {
      const gx = centre.x - (xs[at] as number);
      const gy = centre.y - (ys[at] as number);
      // A node without links has nothing to hold it: pull it in harder.
      const gravity = linked[at] === 1 ? GRAVITY : GRAVITY * LOOSE_GRAVITY;
      const mx = (dx[at] as number) + gx * gravity;
      const my = (dy[at] as number) + gy * gravity;
      const length = Math.hypot(mx, my) || 1;
      const move = Math.min(length, temperature);
      xs[at] = (xs[at] as number) + (mx / length) * move;
      ys[at] = (ys[at] as number) + (my / length) * move;
    }
  }
  return Object.fromEntries(ids.map((id, at) => [id, { x: xs[at] as number, y: ys[at] as number }]));
}

/** The ids that share an edge with `id`, in either direction. */
export function neighbourIds(edges: ReadonlyArray<LayoutEdge>, id: string): ReadonlySet<string> {
  const found = new Set<string>();
  for (const edge of edges) {
    if (edge.from === id) found.add(edge.to);
    if (edge.to === id) found.add(edge.from);
  }
  return found;
}

export function degrees(
  ids: ReadonlyArray<string>,
  edges: ReadonlyArray<LayoutEdge>,
): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(ids.map((id) => [id, 0]));
  for (const edge of edges) {
    if (edge.from in out) out[edge.from] = (out[edge.from] ?? 0) + 1;
    if (edge.to in out) out[edge.to] = (out[edge.to] ?? 0) + 1;
  }
  return out;
}

// ---- The view: a pan and a zoom ----
export interface Transform {
  readonly x: number;
  readonly y: number;
  readonly k: number;
}
export const MIN_ZOOM = 0.3;
export const MAX_ZOOM = 4;
const clampZoom = (k: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));

/** A transform that shows every point inside `width` x `height` with `pad` around. */
export function fitView(
  points: ReadonlyArray<Point>,
  width: number,
  height: number,
  pad = 40,
): Transform {
  if (points.length === 0) return { x: 0, y: 0, k: 1 };
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);
  const k = clampZoom(Math.min((width - 2 * pad) / spanX, (height - 2 * pad) / spanY, 1.6));
  return {
    k,
    x: width / 2 - ((minX + maxX) / 2) * k,
    y: height / 2 - ((minY + maxY) / 2) * k,
  };
}

/** Zoom by `factor` and keep the world point under the screen point (cx, cy) in place. */
export function zoomAt(transform: Transform, cx: number, cy: number, factor: number): Transform {
  // A narrow pane can fit the whole disk below the usual minimum zoom.
  const k = Math.min(MAX_ZOOM, Math.max(Math.min(MIN_ZOOM, transform.k), transform.k * factor));
  const ratio = k / transform.k;
  return { k, x: cx - (cx - transform.x) * ratio, y: cy - (cy - transform.y) * ratio };
}

export function panBy(transform: Transform, dx: number, dy: number): Transform {
  return { ...transform, x: transform.x + dx, y: transform.y + dy };
}

/** A transform that puts `point` in the middle of the view. The zoom is at least `minK`. */
export function centerOn(
  transform: Transform,
  point: Point,
  width: number,
  height: number,
  minK = 1,
): Transform {
  const k = clampZoom(Math.max(transform.k, minK));
  return { k, x: width / 2 - point.x * k, y: height / 2 - point.y * k };
}

export function toScreen(transform: Transform, point: Point): Point {
  return { x: point.x * transform.k + transform.x, y: point.y * transform.k + transform.y };
}
