// The bot of a project as a space station. The distances are in units of the radius of the planet.
// Each pixel looks along a straight line into the model. OrbitSky draws the light with the same grain as the planet.

const TURN = 0.55;
const ROLL = -0.35;
const PITCH = 0.42;
const [cosTurn, sinTurn] = [Math.cos(TURN), Math.sin(TURN)];
const [cosRoll, sinRoll] = [Math.cos(ROLL), Math.sin(ROLL)];
const [cosPitch, sinPitch] = [Math.cos(PITCH), Math.sin(PITCH)];

type Vector = readonly [number, number, number];
const toModel = (x: number, y: number, z: number): Vector => {
  const across = x * cosRoll + y * sinRoll;
  const down = y * cosRoll - x * sinRoll;
  const height = down * cosPitch + z * sinPitch;
  const depth = z * cosPitch - down * sinPitch;
  return [across * cosTurn - depth * sinTurn, height, across * sinTurn + depth * cosTurn];
};
const VIEW = toModel(0, 0, 1);
const SUN = toModel(0.55, -0.72, -0.43);

const outside = (x: number, y: number, z: number) => {
  const a = Math.max(x, 0);
  const b = Math.max(y, 0);
  const c = Math.max(z, 0);
  return Math.sqrt(a * a + b * b + c * c) + Math.min(Math.max(x, y, z), 0);
};
const box = (x: number, y: number, z: number, wide: number, high: number, deep: number) =>
  outside(Math.abs(x) - wide, Math.abs(y) - high, Math.abs(z) - deep);
const tube = (around: number, y: number, radius: number, half: number) => outside(around - radius, Math.abs(y) - half, -1);

type Part = "hull" | "ring" | "panel";
let part: Part = "hull";

/** The distance to the nearest surface. It leaves the name of that surface in `part`. */
function distance(x: number, y: number, z: number): number {
  const around = Math.sqrt(x * x + z * z);
  const height = Math.abs(y);
  let near = Math.min(tube(around, y, 0.2, 0.52), tube(around, y, 0.27, 0.13)) - 0.02;
  part = "hull";
  const edge = Math.max(height - 0.055, 0);
  const ring = Math.sqrt((around - 0.88) ** 2 + edge * edge) - 0.05;
  if (ring < near) {
    near = ring;
    part = "ring";
  }
  // Four arms hold the ring. The nearest one is on the larger axis.
  const along = Math.max(Math.abs(x), Math.abs(z));
  const beside = Math.min(Math.abs(x), Math.abs(z));
  const hull = Math.min(
    box(along - 0.55, y, beside, 0.32, 0.022, 0.022),
    tube(around, height - 0.72, 0.03, 0.24),
    box(x, height - 0.86, z, 0.12, 0.02, 0.02),
  );
  if (hull < near) {
    near = hull;
    part = "hull";
  }
  const panel = box(Math.abs(x) - 0.42, height - 0.86, z, 0.33, 0.17, 0.012);
  if (panel < near) {
    near = panel;
    part = "panel";
  }
  return near;
}

const REACH = 1.3;
const STEP = 0.004;

/** The light of the station at one point of the picture, or null for the sky. The ring is warm, as the ring of the planet. */
export function stationLight(x: number, y: number): { readonly light: number; readonly isWarm: boolean } | null {
  if (x * x + y * y > REACH * REACH) return null;
  const from = toModel(x, y, -1.4);
  let gone = 0;
  let point: Vector | null = null;
  for (let step = 0; step < 64 && gone < 2.8; step++) {
    const at: Vector = [from[0] + VIEW[0] * gone, from[1] + VIEW[1] * gone, from[2] + VIEW[2] * gone];
    const near = distance(...at);
    if (near < STEP) {
      point = at;
      break;
    }
    gone += near * 0.9;
  }
  if (!point) return null;
  const [px, py, pz] = point;
  distance(px, py, pz);
  const surface = part;
  const nx = distance(px + STEP, py, pz) - distance(px - STEP, py, pz);
  const ny = distance(px, py + STEP, pz) - distance(px, py - STEP, pz);
  const nz = distance(px, py, pz + STEP) - distance(px, py, pz - STEP);
  const size = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  const sun = Math.max(0, (nx * SUN[0] + ny * SUN[1] + nz * SUN[2]) / size);
  if (surface === "hull") return { light: 0.07 + 0.92 * sun + 0.06 * Math.sin(py * 60), isWarm: false };
  if (surface === "ring") {
    const angle = Math.atan2(pz, px);
    const isWindow = Math.abs(py) < 0.022 && Math.cos(angle * 30) > 0.35;
    return { light: (0.1 + 0.82 * sun + 0.1 * Math.cos(angle * 36)) * (isWindow ? 0.3 : 1), isWarm: true };
  }
  const u = (Math.abs(px) - 0.42) / 0.33;
  const v = (Math.abs(py) - 0.86) / 0.17;
  const isFrame = Math.abs((((u + 1) * 3) % 1) - 0.5) > 0.42 || Math.abs((((v + 1) * 1.5) % 1) - 0.5) > 0.43;
  return { light: isFrame ? 0.12 : 0.2 + 0.42 * Math.abs(nz / size) * (0.55 + 0.45 * sun) + 0.05 * (u + v), isWarm: false };
}
