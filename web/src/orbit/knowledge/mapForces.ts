// The moving layout and the name placement of the memory map. Pure, so unit tests stay cheap.
import type { GraphKind } from "./brainModel";

export interface MapNode {
  readonly id: string;
  readonly kind: GraphKind;
  readonly title: string;
  readonly radius: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
}
export interface MapEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: "link" | "open" | "topic" | "similar";
}
export interface Spacing {
  readonly repel: number;
  readonly distance: number;
  readonly pull: number;
}

const MAX_STEP = 14;
const FRICTION = 0.86;

/**
 * Moves each note one step. `heat` scales the forces. The held note stays under the pointer.
 * ponytail: compares each pair of notes. Use a quadtree if a library passes about 2000 notes.
 */
export function stepForces(
  notes: ReadonlyMap<string, MapNode>,
  edges: ReadonlyArray<MapEdge>,
  { repel, distance, pull }: Spacing,
  heat: number,
  held: string | null,
  world: { readonly width: number; readonly height: number },
) {
  const nodes = [...notes.values()];
  nodes.forEach((a, i) => {
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j]!;
      const dx = b.x - a.x || 0.01;
      const dy = b.y - a.y;
      const squared = Math.max(120, dx * dx + dy * dy);
      const push = (repel * heat) / squared / Math.sqrt(squared);
      a.vx -= dx * push;
      a.vy -= dy * push;
      b.vx += dx * push;
      b.vy += dy * push;
    }
  });
  for (const edge of edges) {
    const a = notes.get(edge.from);
    const b = notes.get(edge.to);
    if (!a || !b) continue;
    const loose = edge.kind === "topic" || edge.kind === "similar";
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.max(1, Math.hypot(dx, dy));
    const force = ((length - distance * (loose ? 1.25 : 1)) * (loose ? 0.012 : 0.028) * heat) / length;
    a.vx += dx * force;
    a.vy += dy * force;
    b.vx -= dx * force;
    b.vy -= dy * force;
  }
  for (const node of nodes) {
    if (node.id === held) {
      node.vx = 0;
      node.vy = 0;
      continue;
    }
    node.vx = (node.vx + (world.width / 2 - node.x) * pull * heat) * FRICTION;
    node.vy = (node.vy + (world.height / 2 - node.y) * pull * heat) * FRICTION;
    node.x += Math.max(-MAX_STEP, Math.min(MAX_STEP, node.vx));
    node.y += Math.max(-MAX_STEP, Math.min(MAX_STEP, node.vy));
  }
}

const LINE = 14;
const GAP = 6;

/** Keeps the names that fit. A name that would cover a more important name is left out. */
export function placeLabels<T extends { x: number; y: number; width: number; weight: number }>(
  labels: ReadonlyArray<T>,
): T[] {
  const placed: T[] = [];
  for (const label of labels.toSorted((a, b) => b.weight - a.weight)) {
    const covers = placed.some(
      (other) =>
        Math.abs(other.x - label.x) < (other.width + label.width) / 2 + GAP && Math.abs(other.y - label.y) < LINE,
    );
    if (!covers) placed.push(label);
  }
  return placed;
}
