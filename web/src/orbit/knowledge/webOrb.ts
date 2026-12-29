// Puts the flat memory web on a ball. Each folder keeps its own shape, and near folders stay near. Pure, so unit tests stay cheap.
import type { MemoryWebData } from "./webModel";

/** The part of the ball that the folders cover. */
const FILL = 0.62;
const RELAX_STEPS = 160;
/** The notes at the outer edge of a folder do not count for its size. */
const MOST_NOTES = 0.9;
/** A note stays inside this many sizes of its folder. */
const FARTHEST = 1.5;
/** The largest angle between two points of a line. A longer line gets more points, so that it follows the ball. */
const LINE_STEP = 0.1;

type Vector = readonly [number, number, number];
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vector, b: Vector): Vector => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vector): Vector => {
  const size = Math.hypot(...a) || 1;
  return [a[0] / size, a[1] / size, a[2] / size];
};

export interface OrbWeb {
  /** [x, y, z, ...] for each dot, on a ball with the radius 1. */
  readonly places: Float32Array;
  /** The angle on the ball for one unit of the flat web. */
  readonly scale: number;
}

/** The middle of the flat web is at `front`. */
export function orbWeb(web: MemoryWebData, flat: Float32Array, front: Vector): OrbWeb {
  const count = web.ids.length;
  const right = unit(cross([0, 1, 0], front));
  const up = cross(front, right);
  const flatAt = (i: number) => [flat[2 * i]!, flat[2 * i + 1]!] as const;
  /** Moves away from the front, in the same direction as on the flat web. */
  const away = (dx: number, dy: number, angle: number): Vector => {
    const far = Math.hypot(dx, dy) || 1;
    const [side, rise] = [(dx / far) * Math.sin(angle), (-dy / far) * Math.sin(angle)];
    return [0, 1, 2].map((k) => front[k]! * Math.cos(angle) + right[k]! * side + up[k]! * rise) as unknown as Vector;
  };
  let [mx, my] = [0, 0];
  for (let i = 0; i < count; i++) {
    mx += flat[2 * i]! / count;
    my += flat[2 * i + 1]! / count;
  }
  const far = Float64Array.from({ length: count }, (_, i) => Math.hypot(flat[2 * i]! - mx, flat[2 * i + 1]! - my));
  const edge = far.reduce((most, value) => Math.max(most, value), 1);
  // Equal areas of the flat web get equal areas on the ball. The edge of the web comes together at the back.
  const wrap = (i: number): Vector => away(flat[2 * i]! - mx, flat[2 * i + 1]! - my, 2 * Math.asin(Math.min(1, far[i]! / edge) * 0.96));

  const larges: number[] = [];
  const inside = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    const home = web.home[i]!;
    if (home === i) larges.push(i);
    else if (home >= 0) {
      const list = inside.get(home);
      const gap = Math.hypot(flat[2 * i]! - flat[2 * home]!, flat[2 * i + 1]! - flat[2 * home + 1]!);
      if (list) list.push(gap);
      else inside.set(home, [gap]);
    }
  }
  const size = larges.map((star) => {
    const gaps = Float64Array.from(inside.get(star) ?? [20]).sort();
    return Math.max(20, gaps[Math.floor((gaps.length - 1) * MOST_NOTES)]!);
  });
  const total = size.reduce((sum, value) => sum + value * value, 0) || 1;
  const scale = Math.min(0.5 / Math.max(...size, 1), Math.sqrt((4 * FILL) / total));

  const spots = larges.map(wrap);
  for (let step = 0; step < RELAX_STEPS; step++)
    for (let a = 0; a < spots.length; a++)
      for (let b = a + 1; b < spots.length; b++) {
        const least = (size[a]! + size[b]!) * scale;
        const near = dot(spots[a]!, spots[b]!);
        if (near >= Math.cos(Math.min(Math.PI, least))) {
          const gap = Math.acos(Math.min(1, near));
          const apart = [0, 1, 2].map((k) => spots[b]![k]! - spots[a]![k]!) as unknown as Vector;
          // Two stars in one place part in a fixed direction, so that the result is the same each time.
          const [dx, dy, dz] = Math.hypot(...apart) < 1e-6 ? right : unit(apart);
          const move = (least - gap) * 0.2;
          spots[a] = unit([spots[a]![0] - dx * move, spots[a]![1] - dy * move, spots[a]![2] - dz * move]);
          spots[b] = unit([spots[b]![0] + dx * move, spots[b]![1] + dy * move, spots[b]![2] + dz * move]);
        }
      }

  /** The star of each folder, and the turn that takes the front to this star. */
  const turns = new Map(
    larges.map((star, at) => {
      const spot = spots[at]!;
      const axis = cross(front, spot);
      const sine = Math.hypot(...axis);
      return [star, { spot, size: size[at]!, axis: sine < 1e-6 ? up : unit(axis), sine, cosine: dot(front, spot) }] as const;
    }),
  );
  const places = new Float32Array(3 * count);
  for (let i = 0; i < count; i++) {
    const turn = turns.get(web.home[i]!);
    if (!turn) {
      places.set(wrap(i), 3 * i);
      continue;
    }
    const [x, y] = flatAt(i);
    const [sx, sy] = flatAt(web.home[i]!);
    const gap = Math.min(Math.hypot(x - sx, y - sy), turn.size * FARTHEST);
    const place = away(x - sx, y - sy, gap * scale);
    // Rodrigues' rotation formula.
    const lift = cross(turn.axis, place);
    const along = dot(turn.axis, place) * (1 - turn.cosine);
    places.set([0, 1, 2].map((k) => place[k]! * turn.cosine + lift[k]! * turn.sine + turn.axis[k]! * along), 3 * i);
  }
  return { places, scale };
}

export interface OrbCamera {
  /** Column-major 4 by 4 matrices. */
  readonly view: Float32Array;
  readonly projection: Float32Array;
  readonly width: number;
  readonly height: number;
  /** The distance from the camera to the middle of the ball. */
  readonly distance: number;
  /** The radius of the ball. */
  readonly radius: number;
}

/** The ball on the screen. It implements the places and the lines that the flat web also has. */
export interface Globe {
  readonly x: Float32Array;
  readonly y: Float32Array;
  /** From 0 at the back and the edge, to 1 at the front. */
  readonly front: Float32Array;
  /** Adds the part of a line that faces the owner to the current path. */
  readonly trace: (ink: Pick<CanvasRenderingContext2D, "moveTo" | "lineTo">, a: number, b: number) => void;
}

export function globe(places: Float32Array, camera: OrbCamera): Globe {
  const { view, projection, width, height, distance, radius } = camera;
  const count = places.length / 3;
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const front = new Float32Array(count);
  /** At this height above the middle, the ball hides the points behind it. */
  const horizon = radius / distance;
  const at = [0, 0, 0];
  const project = (px: number, py: number, pz: number) => {
    const size = radius / (Math.hypot(px, py, pz) || 1);
    const near = (view[2]! * px + view[6]! * py + view[10]! * pz) * size;
    const depth = distance - near;
    at[0] = (((projection[0]! * (view[0]! * px + view[4]! * py + view[8]! * pz) * size) / depth) * 0.5 + 0.5) * width;
    at[1] = (0.5 - ((projection[5]! * (view[1]! * px + view[5]! * py + view[9]! * pz) * size) / depth) * 0.5) * height;
    at[2] = near / radius - horizon;
  };
  for (let i = 0; i < count; i++) {
    project(places[3 * i]!, places[3 * i + 1]!, places[3 * i + 2]!);
    x[i] = at[0]!;
    y[i] = at[1]!;
    const part = Math.max(0, Math.min(1, at[2]! / 0.3));
    front[i] = part * part * (3 - 2 * part);
  }
  const trace: Globe["trace"] = (ink, a, b) => {
    const [ax, ay, az] = [places[3 * a]!, places[3 * a + 1]!, places[3 * a + 2]!];
    const [bx, by, bz] = [places[3 * b]!, places[3 * b + 1]!, places[3 * b + 2]!];
    const angle = Math.acos(Math.max(-1, Math.min(1, ax * bx + ay * by + az * bz)));
    if (angle < LINE_STEP) {
      if (!front[a] || !front[b]) return;
      ink.moveTo(x[a]!, y[a]!);
      ink.lineTo(x[b]!, y[b]!);
      return;
    }
    const steps = Math.ceil(angle / LINE_STEP);
    const sine = Math.sin(angle) || 1;
    let isDown = false;
    for (let step = 0; step <= steps; step++) {
      const from = Math.sin(angle * (1 - step / steps)) / sine;
      const to = Math.sin((angle * step) / steps) / sine;
      project(ax * from + bx * to, ay * from + by * to, az * from + bz * to);
      const isFront = at[2]! > 0;
      if (isFront && isDown) ink.lineTo(at[0]!, at[1]!);
      else if (isFront) ink.moveTo(at[0]!, at[1]!);
      isDown = isFront;
    }
  };
  return { x, y, front, trace };
}
