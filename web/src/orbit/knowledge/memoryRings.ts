// Two non-interactive layers. The tracks change only with the camera. The dust and moons move on every frame.
type Rgb = readonly [number, number, number];

interface Orbit {
  /** Orbit size in shell radii. */
  readonly size: number;
  /** Tilt toward the viewer, then roll, in radians. */
  readonly tilt: number;
  readonly roll: number;
  readonly weight: number;
}

interface OrbitPoint {
  readonly x: number;
  readonly y: number;
  /** Depth in shell radii. Positive is nearer than the orb centre. */
  readonly near: number;
}

const TAU = 2 * Math.PI;
const SEGMENTS = 120;
const DUST_COUNT = 220;
const TRAIL_STEPS = 30;
const TRAIL_LENGTH = 0.95;

// The belt is three hairlines in one plane. The outer orbit crosses it and carries the second moon.
const BELT: ReadonlyArray<Orbit> = [
  { size: 1.23, tilt: 0.3, roll: -0.24, weight: 0.6 },
  { size: 1.28, tilt: 0.3, roll: -0.24, weight: 1 },
  { size: 1.35, tilt: 0.3, roll: -0.24, weight: 0.45 },
];
const OUTER: Orbit = { size: 1.47, tilt: 0.42, roll: 0.3, weight: 0.6 };
const MOONS = [
  { orbit: BELT[1]!, speed: 0.2, phase: 0.9, size: 3.4 },
  { orbit: OUTER, speed: -0.12, phase: 3.7, size: 2.6 },
] as const;

const DARK_ENDS: readonly [Rgb, Rgb] = [[104, 226, 255], [170, 150, 255]];
const LIGHT_ENDS: readonly [Rgb, Rgb] = [[0, 112, 150], [88, 66, 190]];

const mix = (from: number, to: number, amount: number) => from + (to - from) * amount;
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const noise = (seed: number) => {
  const value = Math.sin(seed * 12.9898) * 43758.5453;
  return value - Math.floor(value);
};

/** How much of an orbit point the viewer sees. The far side passes behind the shell. */
export function orbitVisibility({ x, y, near }: OrbitPoint): number {
  const distance = Math.hypot(x, y);
  if (near >= 0) return distance < 1 ? 0.5 : 1;
  return clamp((distance - 1.02) / 0.1);
}

/** A point of a tilted orbit, turned with the camera so that a drag turns the orb and its orbits together. */
function orbitPoint(view: Float32Array, { size, tilt, roll }: Orbit, angle: number): OrbitPoint {
  const flat = Math.sin(angle) * size;
  const side = Math.cos(angle) * size;
  const lift = -flat * Math.sin(tilt);
  const wx = side * Math.cos(roll) - lift * Math.sin(roll);
  const wy = side * Math.sin(roll) + lift * Math.cos(roll);
  const wz = flat * Math.cos(tilt);
  const near = view[2]! * wx + view[6]! * wy + view[10]! * wz;
  // A light perspective: enough to show which side is near, not enough to bend the ellipse.
  const scale = 1 / (1 - near * 0.07);
  return {
    x: (view[0]! * wx + view[4]! * wy + view[8]! * wz) * scale,
    y: -(view[1]! * wx + view[5]! * wy + view[9]! * wz) * scale,
    near,
  };
}

interface RingFrame {
  readonly ctx: CanvasRenderingContext2D;
  readonly view: Float32Array;
  /** The shell radius on screen, in pixels. */
  readonly radius: number;
  readonly dark: boolean;
  readonly inspecting: boolean;
}

function ringPens({ ctx, radius, dark, inspecting }: RingFrame) {
  const [cool, warm] = dark ? DARK_ENDS : LIGHT_ENDS;
  const opacity = (inspecting ? 0.4 : 1) * (dark ? 1 : 0.85);
  // The hue follows the glow of the orb: cyan on the left, violet on the right.
  const color = (point: OrbitPoint, alpha: number) => {
    const amount = clamp(point.x / 2.6 + 0.5);
    const [r, g, b] = cool.map((value, i) => Math.round(mix(value, warm[i]!, amount)));
    return `rgb(${r} ${g} ${b} / ${(alpha * opacity).toFixed(3)})`;
  };
  const light = ({ near }: OrbitPoint, size: number) => mix(0.24, 1, clamp(near / size / 2 + 0.5));
  const segment = (from: OrbitPoint, to: OrbitPoint, alpha: number, width: number) => {
    if (alpha < 0.01) return;
    ctx.strokeStyle = color(to, alpha);
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(from.x * radius, from.y * radius);
    ctx.lineTo(to.x * radius, to.y * radius);
    ctx.stroke();
  };

  return { opacity, color, light, segment };
}

export function drawMemoryTracks(frame: RingFrame): void {
  const { ctx, view } = frame;
  const { light, segment } = ringPens(frame);
  ctx.save();
  ctx.lineCap = "butt";
  for (const orbit of [...BELT, OUTER]) {
    let from = orbitPoint(view, orbit, 0);
    for (let i = 1; i <= SEGMENTS; i++) {
      const to = orbitPoint(view, orbit, (i / SEGMENTS) * TAU);
      const shade = light(to, orbit.size);
      segment(from, to, orbitVisibility(to) * shade * orbit.weight, 0.7 + 0.9 * shade);
      from = to;
    }
  }
  ctx.restore();
}

export function drawMemoryMoons(frame: RingFrame, seconds: number): void {
  const { ctx, view, radius } = frame;
  const { opacity, color, light, segment } = ringPens(frame);
  ctx.save();
  // Fine dust fills the belt between its hairlines.
  for (let i = 0; i < DUST_COUNT; i++) {
    const size = mix(1.21, 1.38, noise(i + 1));
    const point = orbitPoint(view, { ...BELT[0]!, size }, noise(i + 400) * TAU + seconds * 0.05);
    const shade = light(point, size);
    const alpha = orbitVisibility(point) * shade * mix(0.2, 0.85, noise(i + 900));
    if (alpha < 0.02) continue;
    const dot = mix(0.9, 2.1, noise(i + 1300)) * mix(0.7, 1.2, shade);
    ctx.fillStyle = color(point, alpha);
    ctx.fillRect(point.x * radius - dot / 2, point.y * radius - dot / 2, dot, dot);
  }

  for (const moon of MOONS) {
    const head = moon.phase + seconds * moon.speed;
    const direction = Math.sign(moon.speed);
    let from = orbitPoint(view, moon.orbit, head - direction * TRAIL_LENGTH);
    for (let i = 1; i <= TRAIL_STEPS; i++) {
      const progress = i / TRAIL_STEPS;
      const to = orbitPoint(view, moon.orbit, head - direction * TRAIL_LENGTH * (1 - progress));
      segment(from, to, orbitVisibility(to) * light(to, moon.orbit.size) * progress ** 2, 0.8 + 1.4 * progress);
      from = to;
    }
    const seen = orbitVisibility(from) >= 0.5 ? 1 : orbitVisibility(from);
    if (seen < 0.02) continue;
    const shade = light(from, moon.orbit.size);
    const x = from.x * radius;
    const y = from.y * radius;
    const body = moon.size * mix(0.7, 1.35, shade);
    const glow = ctx.createRadialGradient(x, y, 0, x, y, body * 4.5);
    glow.addColorStop(0, color(from, 0.5 * seen * shade));
    glow.addColorStop(1, color(from, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(x - body * 4.5, y - body * 4.5, body * 9, body * 9);
    // The moon takes its light from the upper left, like the highlight on the orb.
    const surface = ctx.createRadialGradient(x - body * 0.35, y - body * 0.4, 0, x, y, body);
    surface.addColorStop(0, `rgb(255 255 255 / ${(seen * opacity).toFixed(3)})`);
    surface.addColorStop(1, color(from, seen));
    ctx.fillStyle = surface;
    ctx.beginPath();
    ctx.arc(x, y, body, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}
