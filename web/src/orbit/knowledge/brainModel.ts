import { contextLinks } from "./memoryClusters";
import { topicLinks } from "./topicLinks";
// The Brain graph as the view needs it: nodes (with ghosts for unwritten notes), edges, backlinks, search.
import type { BrainGraph, BrainNode, BrainNodeKind } from "../api";
import type { LayoutEdge } from "./forceLayout";

export type GraphKind = BrainNodeKind | "ghost";

export interface GraphNode {
  readonly id: string;
  readonly kind: GraphKind;
  readonly title: string;
  readonly body: string;
  readonly updatedAt: string | null;
  /** A document only: its source folder and its path inside it. */
  readonly sourceId?: string;
  readonly path?: string;
}
export interface GraphEdge extends LayoutEdge {
  readonly resolved: boolean;
  readonly topic?: string;
  readonly similarity?: number;
  /** How strong a line of the map is. A line between folders stands for many links. */
  readonly weight?: number;
}
export interface GraphModel {
  readonly nodes: ReadonlyArray<GraphNode>;
  readonly edges: ReadonlyArray<GraphEdge>;
  readonly byId: ReadonlyMap<string, GraphNode>;
}

export const KIND_LABEL: Record<GraphKind, string> = {
  note: "Note",
  fact: "Fact",
  source: "Source file",
  ghost: "Not written yet",
};

export const ghostId = (title: string) => `ghost:${title.trim().toLowerCase()}`;

const aliasKey = (title:string) => title.trim().normalize("NFC").toLowerCase();

// Several sources can have the same name. Identity stays with the original node.
function memoryNames(nodes:readonly GraphNode[]) {
  const owners = new Map<string,GraphNode[]>();
  for (const node of nodes) {
    if (node.kind === "ghost") continue;
    const names = new Set([aliasKey(node.title)]);
    if (node.kind === "note")
      for (const match of node.body.matchAll(/^Alias:[ \t]*([^\r\n]{1,120})$/gim))
        names.add(aliasKey(match[1]!));
    for (const name of names) {
      if (!name) continue;
      const existing = owners.get(name);
      if (existing) existing.push(node);
      else owners.set(name,[node]);
    }
  }
  return owners;
}

export function memoryConflicts(nodes:readonly GraphNode[]) {
  return [...memoryNames(nodes)].filter(([, owners]) => owners.length>1);
}

export function buildGraphModel(graph: BrainGraph, inferTopics = false): GraphModel {
  const real: GraphNode[] = graph.nodes.map((node: BrainNode) => ({
    id: node.id,
    kind: node.kind,
    title: node.title,
    body: node.body,
    updatedAt: node.updatedAt,
    ...(node.sourceId === undefined ? {} : { sourceId: node.sourceId }),
    ...(node.path === undefined ? {} : { path: node.path }),
  }));
  // Aliases are local graph hints only. Never replace a real title or choose
  // between two owners. The stored edge and its original spelling are untouched.
  const aliases = inferTopics ? memoryNames(real) : new Map<string,GraphNode[]>();
  const ghosts = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const addEdge = (edge: GraphEdge) => edges.set(`${edge.from}>${edge.to}`, edge);
  for (const edge of graph.edges) {
    if (edge.resolved && edge.to !== null) {
      addEdge({ from: edge.from, to: edge.to, resolved: true });
      continue;
    }
    const owners = aliases.get(aliasKey(edge.targetTitle));
    const only = owners?.length === 1 ? owners[0] : undefined;
    const alias = only && aliasKey(only.title)!==aliasKey(edge.targetTitle) ? only.id : undefined;
    if(alias && alias!==edge.from){
      addEdge({from:edge.from,to:alias,resolved:true});
      continue;
    }
    const id = ghostId(edge.targetTitle);
    if (!ghosts.has(id)) {
      ghosts.set(id, { id, kind: "ghost", title: edge.targetTitle, body: "", updatedAt: null });
    }
    addEdge({ from: edge.from, to: id, resolved: false });
  }
  if (inferTopics) {
    contextLinks(real,edges);
    topicLinks(real, edges).forEach(addEdge);
  }
  for(const [from,to] of graph.preserved ?? []) {
    if(!edges.has(from+">"+to) && !edges.has(to+">"+from)) addEdge({from,to,resolved:true,topic:"Preserved connection"});
  }
  const nodes = [...real, ...ghosts.values()];
  return { nodes, edges: [...edges.values()], byId: new Map(nodes.map((node) => [node.id, node])) };
}

/** Notes that link to `id`. */
export function backlinksOf(model: GraphModel, id: string): ReadonlyArray<GraphNode> {
  return unique(model.edges.filter((edge) => !edge.topic && edge.to === id).map((edge) => edge.from), model);
}

/** Notes that `id` links to, ghosts included. */
export function linksOf(model: GraphModel, id: string): ReadonlyArray<GraphNode> {
  return unique(model.edges.filter((edge) => !edge.topic && edge.from === id).map((edge) => edge.to), model);
}

function unique(ids: ReadonlyArray<string>, model: GraphModel): ReadonlyArray<GraphNode> {
  return [...new Set(ids)].flatMap((id) => {
    const node = model.byId.get(id);
    return node ? [node] : [];
  });
}

/** Title matches first (starts with, then contains), then body matches. At most `limit`. */
export function searchNodes(
  nodes: ReadonlyArray<GraphNode>,
  query: string,
  limit = 8,
): ReadonlyArray<GraphNode> {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [];
  const rank = (node: GraphNode): number => {
    const title = node.title.toLowerCase();
    if (title.startsWith(needle)) return 0;
    if (title.includes(needle)) return 1;
    return node.body.toLowerCase().includes(needle) ? 2 : 3;
  };
  return nodes
    .filter((node) => rank(node) < 3)
    .sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title))
    .slice(0, limit);
}

export function kindCounts(nodes: ReadonlyArray<GraphNode>): Record<GraphKind, number> {
  const counts: Record<GraphKind, number> = { note: 0, fact: 0, source: 0, ghost: 0 };
  for (const node of nodes) counts[node.kind] += 1;
  return counts;
}

const SNIPPET_CHARS = 120;

/** The text around the first match of `query` in `body`, on one line. The start of the text when nothing matches. */
export function snippetOf(body: string, query: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  const at = flat.toLowerCase().indexOf(query.trim().toLowerCase());
  const start = Math.max(0, at - 30);
  const cut = flat.slice(start, start + SNIPPET_CHARS);
  return `${start > 0 ? "…" : ""}${cut}${start + SNIPPET_CHARS < flat.length ? "…" : ""}`;
}
