// The places of the dots in the memory web. The rules are the rules of the Obsidian graph: each dot pushes
// all others away, each line pulls its two dots together, and a weak pull holds all of them at the center.
import { createRng } from "./forceLayout";

export interface WebShape {
  /** The number of notes. The first star has this number. */
  readonly notes: number;
  readonly holder: Int32Array;
  readonly home: Int32Array;
  readonly group: Int16Array;
  readonly from: Uint32Array;
  readonly to: Uint32Array;
  /** The length of the name of each large star, in letters. */
  readonly letters: Uint8Array;
}
export interface WebForces {
  /** 1 is the normal value of each force. */
  readonly push: number;
  readonly length: number;
  readonly pull: number;
  /** The width of the space for the web, divided by its height. */
  readonly aspect: number;
}
export const NORMAL_FORCES: WebForces = { push: 1, length: 1, pull: 1, aspect: 1.5 };

const PUSH = 24;
const LARGE_PUSH = 2.5;
const SMALL_PUSH = 3;
const GRAVITY = 0.05;
const LENGTH = { note: 14, across: 60, small: 26, stars: 70, least: 12, area: 6.4 };
const STRENGTH = { note: 0.4, across: 0.09, star: 0.16, stars: 0.3 };
const FRICTION = 0.6;
const FULL_STEPS = 320;
/** Dots that have a place need only a short time to make room for new dots. */
const KNOWN_STEPS = 90;
const KNOWN_HEAT = 0.25;
const COLD = 0.004;
/** A far group of dots counts as one dot. Lower is more exact and slower. */
const NEAR = 0.6;
const DEEPEST = 24;
const CELL = 14;
const NAME = { letter: 17, height: 56, most: 26 };

export const starRadius = (count: number) => LENGTH.least + Math.sqrt(count) * LENGTH.area;

/** Moves the dots and gives the places [x, y, x, y, ...] after each step. The result is the same each time. */
export function* layoutWeb(
  shape: WebShape,
  { push, length, pull, aspect }: WebForces = NORMAL_FORCES,
  known: Float32Array | null = null,
): Generator<Float32Array, void> {
  const { notes, holder, home, group, from, to, letters } = shape;
  const count = holder.length;
  const rng = createRng(7);
  const x = new Float64Array(count);
  const y = new Float64Array(count);
  const vx = new Float64Array(count);
  const vy = new Float64Array(count);
  const isStar = (i: number) => i >= notes;
  const isLarge = (i: number) => i >= notes && holder[i]! < 0;
  const size = new Uint16Array(count);
  const degree = new Uint16Array(count);
  for (let i = 0; i < count; i++) if (home[i]! >= 0) size[home[i]!]! += 1;
  for (let i = 0; i < from.length; i++) {
    degree[from[i]!]! += 1;
    degree[to[i]!]! += 1;
  }

  // Folders with the same colour start near each other.
  const larges = Array.from({ length: count - notes }, (_, i) => notes + i).filter(isLarge);
  const angle = (i: number, at: number) => (group[i]! < 0 ? 9 : group[i]!) * 1.05 + (at % 7) * 0.12;
  larges
    .toSorted((a, b) => group[a]! - group[b]!)
    .forEach((star, at) => {
      const reach = 500 + (at % 9) * 90;
      x[star] = Math.cos(angle(star, at)) * reach;
      y[star] = Math.sin(angle(star, at)) * reach;
    });
  let missing = 0;
  for (let i = 0; i < count; i++) {
    if (known && !Number.isNaN(known[2 * i]!)) {
      x[i] = known[2 * i]!;
      y[i] = known[2 * i + 1]!;
    } else if (!isLarge(i)) {
      missing++;
    }
  }
  for (let i = 0; i < count; i++) {
    if (isLarge(i) || (known && !Number.isNaN(known[2 * i]!))) continue;
    const star = home[i]!;
    x[i] = (star < 0 ? 0 : x[star]!) + (rng() - 0.5) * 160;
    y[i] = (star < 0 ? 0 : y[star]!) + (rng() - 0.5) * 160;
  }
  const isKnown = known !== null && missing < count / 4;
  const steps = isKnown ? KNOWN_STEPS : FULL_STEPS;
  let heat = isKnown ? KNOWN_HEAT : 1;
  const cooling = Math.pow(COLD, 1 / steps);

  const charge = Float64Array.from({ length: count }, (_, i) => -PUSH * push * (isLarge(i) ? LARGE_PUSH : isStar(i) ? SMALL_PUSH : 1));
  const radius = Float64Array.from({ length: count }, (_, i) => (isLarge(i) ? 16 : isStar(i) ? 8 : 2.2 + Math.sqrt(degree[i]!) * 1.1));
  const target = new Float64Array(from.length);
  const strength = new Float64Array(from.length);
  /** The part of the move that the second dot makes. A star moves less than its notes. */
  const share = new Float64Array(from.length).fill(0.5);
  for (let i = 0; i < from.length; i++) {
    const [a, b] = [from[i]!, to[i]!];
    if (isStar(a) && isStar(b)) {
      target[i] = LENGTH.stars;
      strength[i] = STRENGTH.stars;
    } else if (isStar(b)) {
      // The notes fill the area around their star, so each line has its own length.
      const part = 0.25 + (((a * 7919 + b * 31) % 97) / 97) * 0.95;
      target[i] = isLarge(b) ? LENGTH.least + Math.sqrt(size[b]!) * LENGTH.area * part : LENGTH.small;
      strength[i] = STRENGTH.star;
      share[i] = 0.06;
    } else {
      const isInside = home[a] === home[b];
      target[i] = isInside ? LENGTH.note : LENGTH.across;
      strength[i] = isInside ? STRENGTH.note : STRENGTH.across;
    }
    target[i]! *= length;
  }

  // The tree of squares (Barnes and Hut). Each square holds four squares or the dots of one place.
  const most = count * 6 + 64;
  const children = new Int32Array(most * 4);
  const first = new Int32Array(most);
  const width = new Float64Array(most);
  const left = new Float64Array(most);
  const top = new Float64Array(most);
  const mass = new Float64Array(most);
  const middleX = new Float64Array(most);
  const middleY = new Float64Array(most);
  const next = new Int32Array(count);
  const stack = new Int32Array(4 * DEEPEST + 64);
  let cells = 0;
  const cell = (cx: number, cy: number, side: number) => {
    const at = cells++;
    children.fill(-1, at * 4, at * 4 + 4);
    first[at] = -1;
    left[at] = cx;
    top[at] = cy;
    width[at] = side;
    return at;
  };
  const inner = (at: number, i: number) => {
    const half = width[at]! / 2;
    const right = x[i]! >= left[at]! + half ? 1 : 0;
    const low = y[i]! >= top[at]! + half ? 1 : 0;
    const slot = at * 4 + right + 2 * low;
    if (children[slot]! < 0) children[slot] = cell(left[at]! + right * half, top[at]! + low * half, half);
    return children[slot]!;
  };
  const isLeaf = (at: number) => children[at * 4]! < 0 && children[at * 4 + 1]! < 0 && children[at * 4 + 2]! < 0 && children[at * 4 + 3]! < 0;
  const plant = () => {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < count; i++) {
      x0 = Math.min(x0, x[i]!);
      y0 = Math.min(y0, y[i]!);
      x1 = Math.max(x1, x[i]!);
      y1 = Math.max(y1, y[i]!);
    }
    cells = 0;
    cell(x0, y0, Math.max(x1 - x0, y1 - y0) + 1);
    for (let i = 0; i < count; i++) {
      next[i] = -1;
      let at = 0;
      for (let depth = 0; ; depth++) {
        if (!isLeaf(at)) {
          at = inner(at, i);
          continue;
        }
        const other = first[at]!;
        // The tree has no room only when many dots share one place. They then stay together.
        if (other < 0 || depth >= DEEPEST || cells + 8 > most) {
          next[i] = other;
          first[at] = i;
          break;
        }
        first[at] = -1;
        first[inner(at, other)] = other;
      }
    }
    for (let at = cells - 1; at >= 0; at--) {
      let [m, mx, my] = [0, 0, 0];
      for (let i = first[at]!; i >= 0; i = next[i]!) {
        m += charge[i]!;
        mx += charge[i]! * x[i]!;
        my += charge[i]! * y[i]!;
      }
      for (let slot = at * 4; slot < at * 4 + 4; slot++) {
        const child = children[slot]!;
        if (child < 0) continue;
        m += mass[child]!;
        mx += mass[child]! * middleX[child]!;
        my += mass[child]! * middleY[child]!;
      }
      mass[at] = m;
      middleX[at] = mx / m;
      middleY[at] = my / m;
    }
  };
  const repel = (i: number, force: number, dx: number, dy: number) => {
    let squared = dx * dx + dy * dy;
    if (squared < 1) {
      dx = rng() - 0.5;
      dy = rng() - 0.5;
      squared = 1;
    }
    if (squared < 60) squared = Math.sqrt(60 * squared);
    vx[i]! += (dx * force * heat) / squared;
    vy[i]! += (dy * force * heat) / squared;
  };

  const mask = 8191;
  const heads = new Int32Array(mask + 1);
  const slotOf = (gx: number, gy: number) => (Math.imul(gx, 73856093) ^ Math.imul(gy, 19349663)) & mask;
  /** Dots do not cover each other. */
  const spread = () => {
    heads.fill(-1);
    for (let i = 0; i < count; i++) {
      const slot = slotOf(Math.floor(x[i]! / CELL), Math.floor(y[i]! / CELL));
      next[i] = heads[slot]!;
      heads[slot] = i;
    }
    for (let i = 0; i < count; i++) {
      const gx = Math.floor(x[i]! / CELL);
      const gy = Math.floor(y[i]! / CELL);
      for (let u = gx - 1; u <= gx + 1; u++)
        for (let v = gy - 1; v <= gy + 1; v++)
          for (let j = heads[slotOf(u, v)]!; j >= 0; j = next[j]!) {
            if (j <= i) continue;
            const dx = x[j]! - x[i]!;
            const dy = y[j]! - y[i]!;
            const distance = Math.hypot(dx, dy) || 0.1;
            const over = radius[i]! + radius[j]! + 1.6 - distance;
            if (over <= 0) continue;
            const move = (over / distance) * 0.35;
            x[i]! -= dx * move;
            y[i]! -= dy * move;
            x[j]! += dx * move;
            y[j]! += dy * move;
          }
    }
  };
  /** Large stars keep a distance, so that their areas and names do not cover each other. */
  const separate = () => {
    for (const [at, a] of larges.entries())
      for (const b of larges.slice(at + 1)) {
        const dx = x[b]! - x[a]! || 0.1;
        const dy = y[b]! - y[a]! || 0.1;
        const distance = Math.hypot(dx, dy);
        const over = (starRadius(size[a]!) + starRadius(size[b]!)) * 0.75 * length - distance;
        if (over > 0) {
          const move = (over / distance) * 0.12;
          vx[a]! -= dx * move;
          vy[a]! -= dy * move;
          vx[b]! += dx * move;
          vy[b]! += dy * move;
        }
        const names = ((Math.min(NAME.most, letters[a - notes]!) + Math.min(NAME.most, letters[b - notes]!)) / 2) * NAME.letter;
        const cover = NAME.height - Math.abs(dy);
        if (Math.abs(dx) < names && cover > 0) {
          vy[a]! -= Math.sign(dy) * cover * 0.12;
          vy[b]! += Math.sign(dy) * cover * 0.12;
        }
      }
  };

  const places = () => {
    const out = new Float32Array(2 * count);
    for (let i = 0; i < count; i++) {
      out[2 * i] = x[i]!;
      out[2 * i + 1] = y[i]!;
    }
    return out;
  };
  for (let step = 0; step < steps; step++) {
    heat *= cooling;
    for (let i = 0; i < from.length; i++) {
      const [a, b] = [from[i]!, to[i]!];
      const dx = x[b]! + vx[b]! - x[a]! - vx[a]!;
      const dy = y[b]! + vy[b]! - y[a]! - vy[a]!;
      const distance = Math.hypot(dx, dy) || 1;
      const force = ((distance - target[i]!) / distance) * heat * strength[i]!;
      vx[b]! -= dx * force * share[i]!;
      vy[b]! -= dy * force * share[i]!;
      vx[a]! += dx * force * (1 - share[i]!);
      vy[a]! += dy * force * (1 - share[i]!);
    }
    plant();
    for (let i = 0; i < count; i++) {
      stack[0] = 0;
      for (let depth = 1; depth > 0; ) {
        const at = stack[--depth]!;
        const dx = middleX[at]! - x[i]!;
        const dy = middleY[at]! - y[i]!;
        if (isLeaf(at)) {
          for (let j = first[at]!; j >= 0; j = next[j]!) if (j !== i) repel(i, charge[j]!, x[j]! - x[i]!, y[j]! - y[i]!);
        } else if ((width[at]! * width[at]!) / NEAR < dx * dx + dy * dy) repel(i, mass[at]!, dx, dy);
        else for (let slot = at * 4; slot < at * 4 + 4; slot++) if (children[slot]! >= 0) stack[depth++] = children[slot]!;
      }
      // A stronger pull on the short side gives the web the shape of the window.
      vx[i]! -= x[i]! * GRAVITY * Math.max(1, 1 / aspect) * pull * heat;
      vy[i]! -= y[i]! * GRAVITY * Math.max(1, aspect) * pull * heat;
    }
    separate();
    for (let i = 0; i < count; i++) {
      x[i]! += vx[i]! *= FRICTION;
      y[i]! += vy[i]! *= FRICTION;
    }
    spread();
    yield places();
  }
}
