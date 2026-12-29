export type SkyState = "working" | "waiting" | "failed" | "idle";
export interface SkyItem {
  readonly id: string;
  readonly name: string;
  readonly detail: string;
  readonly state: SkyState;
}
/** A small planet with its moons: a team with its members, or a project with its chats. */
export interface SkySystem extends SkyItem {
  /** Color of the group. Without it, the position decides. */
  readonly hue?: number;
  readonly items: ReadonlyArray<SkyItem>;
}
export interface SkyPoint {
  readonly x: number;
  readonly y: number;
}
export interface PlacedSystem extends SkyPoint {
  readonly system: SkySystem;
  /** Distance from the small planet to its moons. */
  readonly reach: number;
  readonly moons: ReadonlyArray<SkyPoint & { readonly item: SkyItem; readonly angle: number }>;
}
export interface SkyLayout {
  readonly scale: number;
  readonly planet: number;
  readonly orbits: ReadonlyArray<{ readonly rx: number; readonly ry: number }>;
  readonly placed: ReadonlyArray<PlacedSystem>;
}

const TURN = Math.PI * 2;
const NAME_GAP = TURN * 0.34;
const LABEL_WIDTH = 34;
const LABEL_HEIGHT = 30;
export const MAX_MOONS = 9;

/** Places the systems on ellipses around the center. Coordinates start at the center of the stage. */
export function layoutSky(systems: ReadonlyArray<SkySystem>, width: number, height: number): SkyLayout {
  const crowd = Math.max(1, systems.length / 6);
  const scale = Math.max(0.5, Math.min(1.25, width / (1080 * crowd), height / (700 * crowd)));
  const reachOf = (count: number) => (count ? Math.min(96, 54 + count * 6) : 20) * scale;
  const widest = Math.max(0, ...systems.map((system) => reachOf(Math.min(MAX_MOONS, system.items.length))));
  const outer = {
    rx: Math.max(120, width / 2 - widest - LABEL_WIDTH),
    ry: Math.max(90, height / 2 - widest - LABEL_HEIGHT),
  };
  const inner = { rx: outer.rx * 0.56, ry: outer.ry * 0.56 };
  // Every second system moves inward when one ellipse cannot hold them all.
  const isDouble = systems.length > 8;
  const placed = systems.map((system, index): PlacedSystem => {
    const orbit = isDouble && index % 2 === 1 ? inner : outer;
    const angle = (index / systems.length) * TURN - TURN * 0.36;
    const x = Math.cos(angle) * orbit.rx;
    const y = Math.sin(angle) * orbit.ry;
    const items = system.items.slice(0, MAX_MOONS);
    const reach = reachOf(items.length);
    return {
      system,
      x,
      y,
      reach,
      moons: items.map((item, moon) => {
        // The name stands under the small planet, so the moons leave that side open.
        const turn = TURN / 4 + NAME_GAP / 2 + ((moon + 0.5) / items.length) * (TURN - NAME_GAP);
        return { item, angle: turn, x: Math.cos(turn) * reach, y: Math.sin(turn) * reach };
      }),
    };
  });
  return {
    scale,
    planet: Math.max(44, Math.min(120, Math.min(width, height) * 0.13)),
    orbits: isDouble ? [outer, inner] : [outer],
    placed,
  };
}
