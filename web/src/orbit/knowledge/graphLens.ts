import type { GraphModel } from "./brainModel";

export const memoryLayers = ["personal","knowledge","episode","procedure","project","failure","agent","conversation","operational","temporary"] as const;
export type MemoryLayer = typeof memoryLayers[number];

// A view only. Changing a label never grants model access or modifies a source.
export function memoryLayer(node: GraphModel["nodes"][number]): MemoryLayer | null {
  if (node.kind==="ghost") return null;
  const label = /(?:^|\s)#memory\/(personal|knowledge|episode|procedure|project|failure|agent|conversation|operational|temporary)\b/i.exec(node.body)?.[1]?.toLowerCase();
  const explicit=memoryLayers.find(layer=>label===layer);
  if(explicit) return explicit;
  if(/^agent(?: memory)?\b/i.test(node.title))return "agent";
  if(/^(chat research|conversation)\b/i.test(node.title))return "conversation";
  if(/^(operation|task report|run report)\b/i.test(node.title))return "operational";
  if(node.kind==="fact") return "personal";
  if(node.kind==="source") return "knowledge";
  if(/^(incident|failure|postmortem|regression)\b/i.test(node.title))return "failure";
  if(/^(decision|project|milestone|adr)\b/i.test(node.title))return "project";
  if(/^(how to|procedure|runbook|recipe)\b/i.test(node.title))return "procedure";
  if(/^(episode|journal|meeting|retrospective)\b/i.test(node.title))return "episode";
  return "knowledge";
}

export function neighborhood(
  model: GraphModel | null,
  id: string | null,
  depth: number,
  from: string,
  to: string,
  layer: MemoryLayer | "all" = "all",
) {
  if (!model) return null;
  const ids = new Set<string>();
  if (id && depth) {
    ids.add(id);
    for (let i = 0; i < depth; i++) {
      const seen = new Set(ids);
      for (const edge of model.edges) {
        if (seen.has(edge.from)) ids.add(edge.to);
        if (seen.has(edge.to)) ids.add(edge.from);
      }
    }
  }
  const start = from ? new Date(from + "T00:00:00").getTime() : -Infinity;
  const end = to ? new Date(to + "T23:59:59.999").getTime() : Infinity;
  const hidden = new Set<string>();
  for (const n of model.nodes) {
    const t = n.updatedAt ? Date.parse(n.updatedAt) : NaN;
    if ((layer !== "all" && memoryLayer(n)!==layer) || (ids.size && !ids.has(n.id)) || ((from || to) && !(t >= start && t <= end)))
      hidden.add(n.id);
  }
  return hidden;
}

// Low-discrepancy slots stay fixed on insertion. A new node can move toward
// an earlier linked node without moving any existing landmark.
type Point = [number, number, number];
export function landmarks(model: GraphModel) {
  const map = new Map<string, Point>();
  const links = new Map<string, string[]>();
  for (const e of model.edges) {
    if (e.topic === "Similar meaning") continue;
    for (const [a, b] of [
      [e.from, e.to],
      [e.to, e.from],
    ] as const) {
      const list = links.get(a) ?? [];
      list.push(b);
      links.set(a, list);
    }
  }
  let index = 0;
  for (const n of model.nodes) {
    const i = ++index;
    const y = 1 - 2 * ((i * 0.7548776662466927) % 1);
    const a = i * 2.39996323;
    const radius = Math.sqrt(1 - y * y);
    const pt: Point = [Math.cos(a) * radius, y, Math.sin(a) * radius];
    const anchor = links.get(n.id)?.find((id) => map.has(id));
    const prior = anchor && map.get(anchor);
    if (prior) for (const k of [0, 1, 2] as const) pt[k] += prior[k] * 0.35;
    const scale =
      (n.kind === "fact" ? 1.38 : n.kind === "source" ? 1.78 : 1.58) / Math.hypot(...pt);
    map.set(n.id, [pt[0] * scale, pt[1] * scale, pt[2] * scale]);
  }
  return map;
}

// Eight independent sign buckets. Bound candidate work per new vector,
// retaining exact pair scoring for small maps.
export function candidateIndex() {
  const buckets = new Map<number, number[]>();
  return (a: Float32Array, i: number) => {
    const ids = new Set<number>();
    for (let band = 0; band < 8; band++) {
      let key = band;
      for (let b = 0; b < 8; b++) key = key * 2 + Number(a[band * 8 + b]! > 0);
      const bucket = buckets.get(key) ?? [];
      for (const j of bucket) ids.add(j);
      bucket.push(i);
      if (bucket.length > 48) bucket.shift();
      buckets.set(key, bucket);
    }
    if (i < 256) return Array.from({ length: i }, (_, j) => j);
    for (let j = i - 8; j < i; j++) ids.add(j);
    return ids;
  };
}
