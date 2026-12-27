import type { GraphNode, GraphEdge, GraphModel } from "./brainModel";

function labels(node: GraphNode) {
  const found = new Map<string, string>();
  for (const match of node.body
    .slice(0, 12000)
    .matchAll(/(?:^|\s)#(project|agent|decision)\/([\p{L}\p{N}_-]{1,80})(?![\p{L}\p{N}_-])/giu)) {
    const kind = match[1]!.toLowerCase();
    const name = match[2]!.normalize("NFKC");
    found.set(
      kind + "/" + name.toLowerCase(),
      kind[0]!.toUpperCase() + kind.slice(1) + " · " + name,
    );
    if (found.size >= 12) break;
  }
  return found;
}

export function contextLinks(nodes: readonly GraphNode[], edges: Map<string, GraphEdge>) {
  const last = new Map<string, string>();
  for (const node of nodes) {
    for (const [key, topic] of labels(node)) {
      const to = last.get(key);
      const from = node.id;
      if (to && to !== from && !edges.has(from + ">" + to) && !edges.has(to + ">" + from))
        edges.set(from + ">" + to, { from, to, resolved: true, topic });
      last.set(key, from);
    }
  }
}

export function memoryClusters(model: GraphModel | null, now: number) {
  const groups = new Map<string, { key: string; title: string; members: Set<string> }>();
  const older = new Set<string>();
  function add(key: string, title: string, ...ids: string[]) {
    const entry = groups.get(key) ?? { key, title, members: new Set<string>() };
    for (const id of ids) entry.members.add(id);
    groups.set(key, entry);
  }
  const neighbors = new Map<string, string[]>();
  for (const node of model?.nodes ?? []) {
    if (node.kind === "ghost") continue;
    if (node.updatedAt && now - Date.parse(node.updatedAt) >= 90 * 86400000) older.add(node.id);
    for (const [key, title] of labels(node)) add(key, title, node.id);
  }
  for (const edge of model?.edges ?? []) {
    if (!edge.resolved || !model?.byId.has(edge.from) || !model.byId.has(edge.to)) continue;
    if (edge.topic && /^(Agent|Project|Decision) · /.test(edge.topic)) continue;
    if (edge.topic && edge.topic !== "Similar meaning" && edge.topic !== "Preserved connection") {
      add("topic/" + edge.topic.toLowerCase(), edge.topic, edge.from, edge.to);
      continue;
    }
    for (const [a, b] of [
      [edge.from, edge.to],
      [edge.to, edge.from],
    ] as const) {
      const list = neighbors.get(a) ?? [];
      list.push(b);
      neighbors.set(a, list);
    }
  }
  const seen = new Set<string>();
  for (const root of neighbors.keys()) {
    if (seen.has(root)) continue;
    const pending = [root];
    const key = "link/" + root;
    const title = "Linked · " + model!.byId.get(root)!.title;
    while (pending.length) {
      const id = pending.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      add(key, title, id);
      for (const other of neighbors.get(id) ?? []) if (!seen.has(other)) pending.push(other);
    }
  }
  const clusters = [...groups.values()]
    .filter((g) => g.members.size > 1)
    .sort((a, b) => b.members.size - a.members.size || a.title.localeCompare(b.title));
  return { clusters, older };
}
