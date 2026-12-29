// The moving layout and the name placement of the memory map. Pure, so unit tests stay cheap.
import type { GraphKind } from "./brainModel";
import type { Point } from "./forceLayout";
import { MAP_RADIUS, noteGap } from "./roundMap";

export interface MapNode {
  readonly id: string;
  readonly kind: GraphKind;
  readonly title: string;
  readonly radius: number;
  readonly home?: Point;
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

export const DEFAULT_SPACING: Spacing = { repel: 1450, distance: 115, pull: 0.018 };

const MAX_STEP = 14;
const FRICTION = 0.86;

// Nearby notes start together, with enough variation for their links to flex as they settle.
export function entryPoint(home: Point, index: number): Point {
  const dx = home.x - MAP_RADIUS;
  const dy = home.y - MAP_RADIUS;
  const phase = index * 2.399963;
  const scale = 0.89 + 0.045 * Math.sin(phase);
  const turn = 0.09 * Math.cos(phase + Math.atan2(dy, dx));
  return {
    x: MAP_RADIUS + dx * scale - dy * turn,
    y: MAP_RADIUS + dy * scale + dx * turn,
  };
}

/**
 * Moves each note one step. `heat` scales the forces. The held note stays under the pointer.
 */
export function stepForces(
  notes: ReadonlyMap<string, MapNode>,
  edges: ReadonlyArray<MapEdge>,
  { repel, distance, pull }: Spacing,
  heat: number,
  held: string | null,
  world: { readonly width: number; readonly height: number; readonly gap?: number },
) {
  const nodes = [...notes.values()];
  const separation = (world.gap ?? noteGap(nodes.length)) * Math.sqrt(repel / DEFAULT_SPACING.repel);
  const local = nodes.every((node) => node.home);
  if (local) nodes.sort((a, b) => a.x - b.x);
  nodes.forEach((a, i) => {
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j]!;
      if (local && b.x - a.x >= separation) break;
      const dx = b.x - a.x || 0.01;
      const dy = b.y - a.y;
      const squared = dx * dx + dy * dy;
      if (a.home && b.home && squared >= separation * separation) continue;
      const length = Math.sqrt(squared);
      const push =
        a.home && b.home
          ? ((separation - length) * 0.12 * heat) / length
          : (repel * heat) / Math.pow(Math.max(120, squared), 1.5);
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
    const target =
      a.home && b.home
        ? (Math.hypot(b.home.x - a.home.x, b.home.y - a.home.y) * distance) /
          DEFAULT_SPACING.distance
        : distance * (loose ? 1.25 : 1);
    const force = ((length - target) * (loose ? 0.012 : 0.028) * heat) / length;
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
    const home = node.home;
    const anchor = home ? 0.03 : 0;
    const gravity = home ? pull - DEFAULT_SPACING.pull : pull;
    node.vx =
      (node.vx +
        ((world.width / 2 - node.x) * gravity + ((home?.x ?? node.x) - node.x) * anchor) * heat) *
      FRICTION;
    node.vy =
      (node.vy +
        ((world.height / 2 - node.y) * gravity + ((home?.y ?? node.y) - node.y) * anchor) * heat) *
      FRICTION;
    node.x += Math.max(-MAX_STEP, Math.min(MAX_STEP, node.vx));
    node.y += Math.max(-MAX_STEP, Math.min(MAX_STEP, node.vy));
  }
}

const LINE = 18;
const GAP = 6;

/** Keeps the names that fit. A name that would cover a more important name is left out. */
export function placeLabels<T extends { x: number; y: number; width: number; weight: number }>(
  labels: ReadonlyArray<T>,
): T[] {
  const placed: T[] = [];
  for (const label of labels.toSorted((a, b) => b.weight - a.weight)) {
    const covers = placed.some(
      (other) =>
        Math.abs(other.x - label.x) < (other.width + label.width) / 2 + GAP &&
        Math.abs(other.y - label.y) < LINE,
    );
    if (!covers) placed.push(label);
  }
  return placed;
}
