import type { ThreadId } from "@orbit/contracts";
import type { ThreadRelationshipGraph } from "@orbit/client-runtime/state/thread-relationships";

export function conversationTree(graph: ThreadRelationshipGraph, current: ThreadId, hidden: (id: ThreadId) => boolean) {
  const children = new Map<ThreadId, Set<ThreadId>>();
  const parents = new Map<ThreadId, ThreadId>();
  const visible = (id: ThreadId) => graph.nodes.get(id)?.thread && !hidden(id);
  for (const edge of graph.edges) {
    const {sourceThreadId: from, targetThreadId: to} = edge;
    if (edge.kind === "transfer" || !visible(from) || !visible(to)) continue;
    if (!parents.has(to)) parents.set(to, from);
    const group = children.get(from) ?? new Set();
    group.add(to);
    children.set(from, group);
  }
  const seen = new Set<ThreadId>();
  let root = current;
  while (parents.has(root) && !seen.has(root)) {
    seen.add(root);
    root = parents.get(root)!;
  }
  seen.clear();
  const result: {id: ThreadId; depth: number; title: string; status: string}[] = [];
  const stack = [{id: root, depth: 0}];
  while (stack.length) {
    const {id, depth} = stack.pop()!;
    const thread = graph.nodes.get(id)?.thread;
    if (!thread || seen.has(id) || hidden(id)) continue;
    seen.add(id);
    result.push({id, depth, title: thread.title, status: thread.activityRunStatus ?? thread.status ?? "Idle"});
    for (const child of [...(children.get(id) ?? [])].reverse()) stack.push({id: child, depth: depth + 1});
  }
  return result;
}
