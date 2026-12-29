// Groups of dots that link to each other most, and the strongest lines. The map and the orb both use them. Pure.
import type { GraphEdge } from "./brainModel";

/** A map with this many dots or fewer shows groups, strongest lines and names. */
export const NAMED_DOTS = 200;
/** The lines that each dot can add at rest. A dot that many dots prefer keeps all their lines. */
const LINES_EACH = 2;

/** One colour for each group, on a dark page and on a light page. Names and places also tell the groups apart. */
export const GROUP_COLORS = {
  dark: ["#5aa6f5", "#f08a4b", "#2cc4a5", "#ee6fa4", "#a695f7", "#dcae3c"],
  light: ["#257de0", "#d9560f", "#008f73", "#cf3f7c", "#6a4ce2", "#a87200"],
} as const;

/** One folder with all its notes as dots, or one note that has no folder. */
export interface Island {
  readonly id: string;
  /** Null for a note that has no folder. */
  readonly name: string | null;
  readonly group: number | undefined;
  readonly notes: ReadonlyArray<string>;
}
/** Every note of a large library, folder by folder. */
export interface Islands {
  readonly list: ReadonlyArray<Island>;
  /** The links between the folders. */
  readonly lines: ReadonlyArray<GraphEdge>;
}
/** The notes with the most links go to the middle of their island. */
export const byLinks = (notes: ReadonlyArray<string>, degree: Readonly<Record<string, number>>) =>
  notes.toSorted((a, b) => (degree[b] ?? 0) - (degree[a] ?? 0));

const weightOf = (edge: GraphEdge) => edge.weight ?? 1;

/** The two strongest lines of each dot. They show the structure without a net of weak lines. */
export function strongestLines(edges: ReadonlyArray<GraphEdge>): GraphEdge[] {
  const used = new Map<string, number>();
  const keep = new Set<GraphEdge>();
  for (const edge of edges.toSorted((a, b) => weightOf(b) - weightOf(a)))
    for (const id of [edge.from, edge.to]) {
      const count = used.get(id) ?? 0;
      if (count >= LINES_EACH) continue;
      used.set(id, count + 1);
      keep.add(edge);
    }
  return edges.filter((edge) => keep.has(edge));
}

/**
 * The group number of each dot, largest group first. A dot without a group is not in the result.
 * Joins the two groups that gain the most from it (greedy modularity) until no pair gains.
 */
export function findGroups(
  ids: ReadonlyArray<string>,
  edges: ReadonlyArray<GraphEdge>,
): Map<string, number> {
  const count = ids.length;
  const index = new Map(ids.map((id, i) => [id, i]));
  const between = Array.from({ length: count }, () => new Float64Array(count));
  const share = new Float64Array(count);
  let total = 0;
  for (const edge of edges) {
    const a = index.get(edge.from);
    const b = index.get(edge.to);
    if (a === undefined || b === undefined || a === b) continue;
    const weight = weightOf(edge);
    between[a]![b]! += weight;
    between[b]![a]! += weight;
    share[a]! += weight;
    share[b]! += weight;
    total += 2 * weight;
  }
  const members = ids.map((id) => [id]);
  // ponytail: cubic scan, fine for the 200 dots of one view. Use a heap for more dots.
  for (let live = ids.map((_, i) => i); total > 0; ) {
    let best = 0;
    let pair: [number, number] | null = null;
    for (const a of live)
      for (const b of live) {
        if (b <= a || !between[a]![b]) continue;
        const gain = between[a]![b]! / total - (share[a]! * share[b]!) / (total * total);
        if (gain > best) {
          best = gain;
          pair = [a, b];
        }
      }
    if (!pair) break;
    const [a, b] = pair;
    members[a]!.push(...members[b]!);
    members[b] = [];
    share[a]! += share[b]!;
    for (const c of live) {
      between[a]![c]! += between[b]![c]!;
      between[c]![a]! += between[c]![b]!;
    }
    live = live.filter((c) => c !== b);
  }
  return numberGroups(members);
}

/** Gives the groups their numbers. Only the first groups have a colour. A dot on its own is not a group. */
export function numberGroups(members: ReadonlyArray<ReadonlyArray<string>>, least = 2): Map<string, number> {
  return new Map(
    members
      .filter((group) => group.length >= least)
      .toSorted((a, b) => b.length - a.length)
      .flatMap((group, number) => group.map((id) => [id, number] as const)),
  );
}

/** A folder name without its order number and its dashes: "04-Web-APIs" becomes "Web APIs". */
export function plainName(name: string): string {
  const text = name.replace(/^\d{1,3}[-_. ]+(?=.*\p{L})/u, "").replace(/[-_]+/g, " ").trim();
  return text || name;
}
