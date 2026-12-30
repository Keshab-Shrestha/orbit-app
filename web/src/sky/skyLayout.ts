import type { CraftShape } from "./craftKind";

export type SkyState = "working" | "waiting" | "failed" | "idle";
export interface SkyItem {
  readonly id: string;
  readonly name: string;
  readonly detail: string;
  readonly state: SkyState;
  /** Without a shape, the row shows text only. */
  readonly craft?: CraftShape;
  /** Without a color, a row has the color of its card. */
  readonly hue?: number;
}
/** One card: a team with its crew, or a project with its chats. */
export interface SkySystem extends Omit<SkyItem, "craft"> {
  /** A bot is a station. */
  readonly craft?: CraftShape | "station";
  readonly hue: number;
  readonly items: ReadonlyArray<SkyItem>;
}

/** The parts of a card. Crew with work has rows. Free crew of a large team parks in a grid. */
export interface Crew {
  readonly rows: ReadonlyArray<SkyItem>;
  readonly parked: ReadonlyArray<SkyItem>;
}

const SMALL_TEAM = 3;
const PARKED_IN_LINE = 4;

export function crewOf({ items }: SkySystem): Crew {
  const busy = items.filter((item) => item.state !== "idle");
  const free = items.filter((item) => item.state === "idle");
  const canPark = items.length > SMALL_TEAM && free.every((item) => item.craft);
  return canPark ? { rows: busy, parked: free } : { rows: [...busy, ...free], parked: [] };
}

/** The approximate height of a card in lines. */
const weightOf = (system: SkySystem, maxRows: number) => {
  const { rows, parked } = crewOf(system);
  return 2 + Math.min(rows.length, maxRows + 1) + Math.ceil(parked.length / PARKED_IN_LINE) * 1.6;
};

/** Puts each card on the shorter side of the planet, so the order stays the same and the sides stay equal. */
export function splitSides(systems: ReadonlyArray<SkySystem>, maxRows: number): readonly [ReadonlyArray<SkySystem>, ReadonlyArray<SkySystem>] {
  const sides: [SkySystem[], SkySystem[]] = [[], []];
  const height = [0, 0];
  for (const system of systems) {
    const side = height[0]! <= height[1]! ? 0 : 1;
    sides[side].push(system);
    height[side]! += weightOf(system, maxRows);
  }
  return sides;
}
