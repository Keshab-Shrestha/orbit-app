import type { BrainNode } from "../api/types";
import type { GraphEdge, GraphModel } from "./brainModel";

// Preserve Markdown structure, numbers, literal code, citations and link destinations.
// Only remove an identical prefix of complete paragraphs. In particular, don't
// deduplicate individual lines inside a list, table or fenced code block.
export function newContent(previous: string, incoming: string) {
  const text = incoming.replaceAll("\r\n", "\n").trim();
  const old = "\n\n" + previous.replaceAll("\r\n", "\n").trim() + "\n\n";
  if (old.includes("\n\n" + text + "\n\n")) return "";
  let offset = 0;
  for (const match of text.matchAll(/\n\n/g)) {
    const prefix = text.slice(0, match.index);
    if (!old.includes("\n\n" + prefix + "\n\n")) break;
    if (/^(?:```|~~~)/m.test(prefix)) break;
    offset = prefix.length + 2;
  }
  const extra = text.slice(offset);
  return old.includes("\n\n" + extra + "\n\n") ? "" : extra;
}

export function duplicateNote(nodes: readonly BrainNode[], title: string, body: string) {
  const label = title.trim().normalize().toLowerCase();
  const text = body.trim();
  for (const node of nodes) {
    if (node.kind !== "note" || node.title.trim().normalize().toLowerCase() !== label) continue;
    if (node.body.trim() === text) return { node, body: node.body };
    if (!text || text.startsWith("Source · ") || node.body.startsWith("Source · ")) continue;
    const extra = newContent(node.body, text);
    if (!extra) return { node, body: node.body };
    // A title alone, boilerplate heading, or similar topic isn't evidence.
    const shared = text.slice(0, text.length - extra.length).trim();
    if (shared.length < 48 || shared.length < Math.min(node.body.length, text.length) * 0.35)
      continue;
    return { node, body: node.body + "\n\n" + extra };
  }
  return undefined;
}

// Wiki links live in the note. Meaning and topic links are ranked, so keep
// previously displayed neighbors across an update even if rankings change.
const key = (id: string) => "orbit.memory.links.v1." + id;
function read(id: string): GraphEdge[] {
  try {
    return JSON.parse(localStorage.getItem(key(id)) ?? "[]");
  } catch {
    return [];
  }
}
// Keep just identifiers, never the text of notes or search terms. A chat
// can be captured before the map has opened in the current session.
const lastMap = "orbit.memory.lastMap.v1";
export function rememberGraph(model: GraphModel) {
  const pairs = model.edges.filter((e) => e.topic).map((e) => [e.from, e.to]);
  try {
    localStorage.setItem(lastMap, JSON.stringify(pairs));
  } catch {
    /* Storage pressure must not prevent the graph rendering. */
  }
}
export function preserveNeighbors(id: string) {
  const links = read(id);
  const pairs: [string, string][] = JSON.parse(localStorage.getItem(lastMap) ?? "[]");
  for (const [from, to] of pairs) {
    const e = { from, to, resolved: true, topic: "Preserved connection" };
    if (
      e.topic &&
      (e.from === id || e.to === id) &&
      !links.some((l) => l.from === e.from && l.to === e.to)
    )
      links.push(e);
  }
  return links.map(e=>e.from===id ? e.to : e.from);
}
export function withPreservedLinks(model: GraphModel) {
  const edges = [...model.edges];
  const pairs = new Set(edges.map((e) => e.from + ">" + e.to));
  for (const n of model.nodes) {
    if (n.kind !== "note") continue;
    for (const e of read(n.id)) {
      if (
        !model.byId.has(e.from) ||
        !model.byId.has(e.to) ||
        pairs.has(e.from + ">" + e.to) ||
        pairs.has(e.to + ">" + e.from)
      )
        continue;
      edges.push({ ...e, topic: "Preserved connection" });
      pairs.add(e.from + ">" + e.to);
    }
  }
  return edges.length === model.edges.length ? model : { ...model, edges };
}
