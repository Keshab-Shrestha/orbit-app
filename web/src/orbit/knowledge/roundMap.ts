import { degrees, layoutGraph, type LayoutEdge, type Point, type Transform } from "./forceLayout";

const TAU = 2 * Math.PI;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
export const MAP_RADIUS = 300;
export const MAP_WORLD = { width: 2 * MAP_RADIUS, height: 2 * MAP_RADIUS };

export function noteGap(count: number) {
  return Math.min(64, (1.48 * MAP_RADIUS) / Math.sqrt(Math.max(1, count)));
}

function polar(angle: number, radius: number): Point {
  return { x: MAP_RADIUS + Math.cos(angle) * radius, y: MAP_RADIUS + Math.sin(angle) * radius };
}

// Only nearby points can collide. Keep the rim fixed as crowded groups expand.
function separate(points: Map<string, Point>, rim: number) {
  const entries = Array.from(points, ([id, p]) => ({ id, ...p }));
  const end = entries.length - rim;
  const gap = noteGap(entries.length);
  const stride = Math.ceil((2 * MAP_RADIUS) / gap) + 4;
  for (let pass = 0; pass < 50; pass++) {
    const grid = new Map<number, number[]>();
    let overlap = 0;
    for (let i = entries.length - 1; i >= 0; i--) {
      const a = entries[i]!;
      const cell = Math.floor(a.x / gap) + stride * Math.floor(a.y / gap);
      if (i < end) {
        for (let y = -1; y <= 1; y++)
          for (let x = -1; x <= 1; x++) {
            const nearby = grid.get(cell + y * stride + x);
            if (!nearby) continue;
            for (const j of nearby) {
              const b = entries[j]!;
              const dx = a.x - b.x || 0.001;
              const dy = a.y - b.y;
              const d = Math.hypot(dx, dy);
              if (d >= gap) continue;
              overlap = Math.max(overlap, gap - d);
              const shift = ((gap - d) / d) * (j >= end ? 1 : 0.5);
              a.x += dx * shift;
              a.y += dy * shift;
              if (j < end) {
                b.x -= dx * shift;
                b.y -= dy * shift;
              }
            }
          }
        const dx = a.x - MAP_RADIUS,
          dy = a.y - MAP_RADIUS;
        const limit = (MAP_RADIUS - gap * 0.68) / Math.hypot(dx, dy);
        if (limit < 1) {
          a.x = MAP_RADIUS + dx * limit;
          a.y = MAP_RADIUS + dy * limit;
        }
      }
      const bucket = grid.get(cell);
      if (bucket) bucket.push(i);
      else grid.set(cell, [i]);
    }
    if (overlap < 0.2) break;
  }
  for (const { id, x, y } of entries) points.set(id, { x, y });
}

// Solve connections first. Unlinked notes occupy the remaining area without exerting
// thousands of unnecessary forces on the connected groups.
export function roundMap(
  ids: readonly string[],
  edges: readonly LayoutEdge[],
  initial?: Readonly<Record<string, Point>>,
) {
  const degree = degrees(ids, edges);
  const connected = ids.filter((id) => degree[id]);
  const loose = ids.filter((id) => !degree[id]);
  const count = ids.length;
  const points = new Map<string, Point>();
  if (count < 2) {
    if (ids[0] !== undefined) points.set(ids[0], polar(0, 0));
    return { points, degree };
  }
  const raw = layoutGraph(connected, edges, {
    ...MAP_WORLD,
    iterations: Math.max(8, Math.min(160, Math.round(40000 / Math.max(1, connected.length)))),
    ...(initial ? { initial } : {}),
  });
  const linked = connected
    .map((id) => {
      const { x, y } = raw[id]!;
      const dx = x - MAP_RADIUS,
        dy = y - MAP_RADIUS;
      return { id, angle: Math.atan2(dy, dx), radius: Math.hypot(dx, dy) };
    })
    .sort((a, b) => a.radius - b.radius);

  // Use real peripheral notes to describe the silhouette, even on a fully linked map.
  // Keep their angular order, choosing the rotation that moves them the least.
  const rim = count < 4 ? count : Math.min(count - 1, Math.round(2.55 * Math.sqrt(count)));
  const outer = linked.splice(Math.max(0, count - rim)).sort((a, b) => a.angle - b.angle);
  const slots = new Map(outer.map((p, i) => [Math.floor((i * rim) / outer.length), p]));
  const rotation =
    [...slots].reduce((sum, [slot, p]) => sum + p.angle - (TAU * slot) / rim, 0) /
    Math.max(1, outer.length);
  const remaining = loose.splice(Math.max(0, loose.length - rim));
  const extent = linked.at(-1)?.radius || 1;
  const innerRadius = linked.length === 1 ? 0 : MAP_RADIUS * Math.sqrt(linked.length / count);
  for (const [i, p] of linked.entries()) {
    const natural = p.radius / extent;
    const uniform = Math.sqrt((i + 0.5) / linked.length);
    points.set(p.id, polar(p.angle, innerRadius * (0.6 * natural + 0.4 * uniform)));
  }
  // Equal increments of squared radius give each independent note the same area.
  for (const [i, id] of loose.entries()) {
    const radius = MAP_RADIUS * Math.sqrt((linked.length + i + (linked.length ? 0.5 : 0)) / count);
    points.set(id, polar(i * GOLDEN_ANGLE, radius));
  }
  let next = 0;
  for (let i = 0; i < rim; i++) {
    const id = slots.get(i)?.id ?? remaining[next++]!;
    const angle = rotation + (TAU * (i + 0.08 * Math.sin(i * GOLDEN_ANGLE))) / rim;
    const radius = MAP_RADIUS * (0.992 + 0.008 * Math.cos(i * GOLDEN_ANGLE));
    points.set(id, polar(angle, radius));
  }
  if (count >= 9) separate(points, rim);
  return { points, degree };
}

/**
 * Puts `members` in a disk where the dot `id` was. Each other point moves straight out from there,
 * by less when it is far away, so the rest of the map keeps its shape.
 */
export function openDisk(
  points: ReadonlyMap<string, Point>,
  id: string,
  members: readonly string[],
  gap: number,
) {
  const center = points.get(id) ?? polar(0, 0);
  const disk = 0.525 * gap * Math.sqrt(members.length);
  const room = disk + gap / 2;
  const next = new Map<string, Point>();
  for (const [key, p] of points) {
    if (key === id) continue;
    const dx = p.x - center.x,
      dy = p.y - center.y;
    const d = Math.hypot(dx, dy) || 0.01;
    const grow = Math.hypot(d, room) / d;
    next.set(key, { x: center.x + dx * grow, y: center.y + dy * grow });
  }
  for (const [i, key] of members.entries()) {
    const radius = disk * Math.sqrt((i + 0.5) / members.length);
    const angle = i * GOLDEN_ANGLE;
    next.set(key, {
      x: center.x + Math.cos(angle) * radius,
      y: center.y + Math.sin(angle) * radius,
    });
  }
  return next;
}

export function fitDisk(
  width: number,
  height: number,
  radius: number,
  desktop: boolean,
): Transform {
  const top = desktop ? 66 : 22;
  const bottom = width <= 820 ? 108 : 62;
  const available = Math.max(1, height - top - bottom);
  const span = Math.max(1, Math.min(width - 44, available));
  const k = Math.min(2.5, span / (2 * Math.max(1, radius)));
  return { x: width / 2 - MAP_RADIUS * k, y: top + available / 2 - MAP_RADIUS * k, k };
}
