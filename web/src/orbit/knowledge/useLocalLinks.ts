import { candidateIndex } from "./graphLens";
import { localVectors, savedVectors } from "./localVectors";
import { rememberGraph, withPreservedLinks } from "./noteMerge";
import { useEffect, useState, useMemo } from "react";
import { macDesktop } from "../../lib/macDefaults";
import type { GraphEdge, GraphModel, GraphNode } from "./brainModel";

// The same text as `overview` in sidecar/src/rag/memoryVectors.ts, so both make the same vector.
function passage(node: GraphNode) {
  const text = node.body
    .replace(/^(Chat research|Source) · .*\n/, "")
    .split("\nSearch references\n")[0]!
    .trim();
  const excerpt =
    text.length <= 3200
      ? text
      : [
          text.slice(0, 1400),
          text.slice(Math.floor(text.length / 2) - 450, Math.floor(text.length / 2) + 450),
          text.slice(-900),
        ].join("\n");
  return (node.title + "\n" + excerpt).slice(0, 4096);
}

// Notes in the saved index need no model. Facts, documents and new notes are still matched live.
async function vectorsOf(nodes: readonly GraphNode[], signal: AbortSignal) {
  const saved = await savedVectors(signal).catch(() => {
    signal.throwIfAborted();
    return new Map<string, never>();
  });
  const vectors = nodes.map((node) => {
    const entry = node.kind === "note" ? saved.get(node.id) : undefined;
    return entry && node.updatedAt && Date.parse(node.updatedAt) === entry.updatedAt
      ? entry.vector
      : undefined;
  });
  const missing = nodes.filter((_, i) => !vectors[i]);
  const live = missing.length ? await localVectors(missing.map(passage), signal, true) : [];
  let next = 0;
  return vectors.map((vector) => vector ?? live[next++]!);
}

async function connect(graph: GraphModel, signal: AbortSignal) {
  const nodes = graph.nodes.filter((n) => n.kind !== "ghost");
  const vectors = await vectorsOf(nodes, signal);
  // Both signals can support the same relationship. Enrich inferred edges
  // in place in the projection, preserving authored links and their direction.
  const linked = new Map(graph.edges.map((e) => [e.from + ">" + e.to, e]));
  const scores = new Map<GraphEdge, number>();
  const candidates: GraphEdge[] = [];
  const candidatesFor = candidateIndex();
  let until = performance.now() + 8;
  for (const [i, a] of vectors.entries()) {
    const from = nodes[i]!.id;
    const best: GraphEdge[] = [];
    for (const j of candidatesFor(a, i)) {
      if (performance.now() > until) {
        await new Promise((resolve) => window.setTimeout(resolve, 0));
        signal.throwIfAborted();
        until = performance.now() + 8;
      }
      const b = vectors[j]!;
      let score = 0;
      for (let k = 0; k < a.length; k++) score += a[k]! * b[k]!;
      if (score < 0.76) continue;
      const to = nodes[j]!.id;
      const existing = linked.get(from + ">" + to) ?? linked.get(to + ">" + from);
      if (existing) {
        if (existing.topic) scores.set(existing, score);
        continue;
      }
      best.push({ from, to, resolved: true, topic: "Similar meaning", similarity: score });
    }
    candidates.push(...best.sort((a, b) => b.similarity! - a.similarity!).slice(0, 3));
  }
  const degree = new Map<string, number>();
  const additional = candidates
    .sort((a, b) => b.similarity! - a.similarity!)
    .filter(({ from, to }) => {
      if ((degree.get(from) ?? 0) >= 3 || (degree.get(to) ?? 0) >= 3) return false;
      for (const id of [from, to]) degree.set(id, (degree.get(id) ?? 0) + 1);
      return true;
    });
  if (!scores.size && !additional.length) return graph;
  const edges = graph.edges.map((edge) => {
    const similarity = scores.get(edge);
    return similarity === undefined ? edge : { ...edge, similarity };
  });
  return { ...graph, edges: [...edges, ...additional] };
}

export function useLocalLinks(base: GraphModel | null) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    base: GraphModel;
    model: GraphModel;
    revision: number;
    status: string;
  }>();
  const enabled = macDesktop && base && base.nodes.filter((n) => n.kind !== "ghost").length >= 2;
  useEffect(() => {
    if (!enabled || !base) return;
    const abort = new AbortController();
    void connect(base, abort.signal)
      .then((model) => {
        if (abort.signal.aborted) return;
        setResult({ base, model, revision, status: "Local matching on" });
      })
      .catch(() => {
        if (!abort.signal.aborted)
          setResult({ base, model: base, revision, status: "Local matching offline · Retry" });
      });
    return () => abort.abort();
  }, [base, enabled, revision]);
  const current =
    result && result.base === base && result.revision === revision ? result : undefined;
  const raw = current?.model ?? base;
  const model = useMemo(() => (macDesktop && raw ? withPreservedLinks(raw) : raw), [raw]);
  useEffect(() => {
    if (macDesktop && model && current?.status === "Local matching on") rememberGraph(model);
  }, [model, current]);
  return {
    model,
    status: enabled ? (current?.status ?? "Matching locally…") : "",
    retry: () => setRevision((v) => v + 1),
  };
}
