import type { OrbitApi } from "./orbitApi";
import type { MockBus } from "./mockBus";
import { OrbitApiError } from "./liveHttp";
import { orbitNotFound } from "./mockCollection";
import type { BrainEdge, BrainGraph, BrainNode, BrainSource, RagHit, RagNeighbor, ScreenMemoryEntry } from "./types";

const LINK_PATTERN = /\[\[([^\]]+)\]\]/g;

/** Edges come from the [[links]] in the note bodies. A link to a missing note is unresolved. */
export function edgesOf(nodes: ReadonlyArray<BrainNode>): ReadonlyArray<BrainEdge> {
  const byTitle = new Map(nodes.map((node) => [node.title.toLowerCase(), node]));
  return nodes.flatMap((node) =>
    [...node.body.matchAll(LINK_PATTERN)].map((match) => {
      const targetTitle = (match[1] ?? "").trim();
      const target = byTitle.get(targetTitle.toLowerCase());
      return { from: node.id, to: target?.id ?? null, targetTitle, resolved: target !== undefined };
    }),
  );
}

/** The brain area of the mock: notes, links and sources. */
export function createBrainMock(
  seed: BrainGraph,
  bus: MockBus,
  now: () => string,
): OrbitApi["brain"] {
  let nodes: ReadonlyArray<BrainNode> = structuredClone([...seed.nodes]);
  let sources: ReadonlyArray<BrainSource> = structuredClone([...seed.sources]);
  let screenMemories: ReadonlyArray<ScreenMemoryEntry> = [];
  let counter = nodes.length + sources.length;
  const changed = (type: "created" | "updated" | "deleted", id: string) =>
    bus.emit({ area: "brain", type, id });

  return {
    graph: async () => ({ nodes, edges: edgesOf(nodes), sources }),
    async saveNote(note) {
      const existing =
        note.id === undefined ? undefined : nodes.find((node) => node.id === note.id);
      if (note.id !== undefined && !existing) throw orbitNotFound("brain", note.id);
      const saved: BrainNode = {
        id: existing?.id ?? `brain-new-${++counter}`,
        kind: existing?.kind ?? "note",
        title: note.title,
        body: note.body,
        updatedAt: now(),
      };
      nodes = existing
        ? nodes.map((node) => (node.id === saved.id ? saved : node))
        : [...nodes, saved];
      changed(existing ? "updated" : "created", saved.id);
      return saved;
    },
    async deleteNote(id) {
      if (!nodes.some((node) => node.id === id)) throw orbitNotFound("brain", id);
      nodes = nodes.filter((node) => node.id !== id);
      changed("deleted", id);
    },
    async search(query) {
      const needle = query.trim().toLowerCase();
      if (needle === "") return nodes;
      return nodes.filter(
        (node) =>
          node.title.toLowerCase().includes(needle) || node.body.toLowerCase().includes(needle),
      );
    },
    async rag(input) {
      const t0 = performance.now();
      const q = input.query.trim().toLowerCase();
      const terms = q.split(/\s+/).filter((t) => t.length > 1);
      const limit = Math.min(Math.max(input.limit ?? 8, 1), 30);
      if (!q || terms.length === 0) {
        return {
          items: [],
          stats: { totalChunks: nodes.length, totalNodes: nodes.length, embeddingCount: 0, indexedTokens: 0, elapsedMs: 0, strategy: "hybrid-bm25-vector-rrf-mmr-graph" },
          contextBlock: "",
        };
      }
      const allEdges = edgesOf(nodes);
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const scored = nodes
        .filter((n) => (!input.sourceIds || input.sourceIds.length === 0 || (n.sourceId !== undefined && input.sourceIds.includes(n.sourceId))) && (!input.kinds || input.kinds.length === 0 || input.kinds.includes(n.kind)))
        .map((n) => {
          const hay = `${n.title}\n${n.body}`.toLowerCase();
          const matchedTerms = terms.filter((t) => hay.includes(t));
          const bm25Score = matchedTerms.length * 1.4 + (hay.includes(q) ? 1.2 : 0);
          const semanticScore = terms.length > 0 ? matchedTerms.length / terms.length : 0;
          const neighbors: RagNeighbor[] = input.includeNeighbors === false
            ? []
            : allEdges
                .filter((e) => e.resolved && (e.from === n.id || e.to === n.id))
                .flatMap((e) => {
                  const otherId = e.from === n.id ? e.to : e.from;
                  const other = otherId ? byId.get(otherId) : undefined;
                  return other
                    ? [{ id: other.id, title: other.title, kind: other.kind, relation: e.from === n.id ? "link" : "backlink" }]
                    : [];
                })
                .slice(0, 4);
          const graphBoost = neighbors.length > 0 && matchedTerms.length > 0 ? 0.14 : 0;
          const score = Math.min(1, Math.round(((bm25Score * 0.25 + semanticScore * 0.55 + graphBoost) / 1.1) * 1000) / 1000);
          const hit: RagHit = {
            id: `${n.id}#c0`,
            nodeId: n.id,
            kind: n.kind,
            title: n.title,
            chunk: n.body || n.title,
            score,
            bm25Score: Math.round(bm25Score * 1000) / 1000,
            semanticScore: Math.round(semanticScore * 1000) / 1000,
            graphBoost,
            matchedTerms,
            ...(n.path ? { source: n.path } : {}),
            neighbors,
            updatedAt: n.updatedAt,
          };
          return hit;
        })
        .filter((h) => h.matchedTerms.length > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
      return {
        items: scored,
        stats: {
          totalChunks: nodes.length,
          totalNodes: nodes.length,
          embeddingCount: 0,
          indexedTokens: 0,
          elapsedMs: Math.round(performance.now() - t0),
          strategy: "hybrid-bm25-vector-rrf-mmr-graph",
        },
        contextBlock: scored.map((h, i) => `[${i + 1}] (${h.kind} · ${h.title}) ${h.chunk}`).join("\n"),
      };
    },
    async ragEmbed(items) {
      return { saved: items.length };
    },
    async ragUnembedded(limit = 20) {
      return nodes.slice(0, limit).map((n) => ({
        nodeId: n.id,
        kind: n.kind,
        title: n.title,
        text: `${n.title}\n${n.body}`,
        tokenEstimate: Math.max(1, Math.round((n.title.length + n.body.length) / 4)),
      }));
    },
    async addSource(path) {
      const clean = path.trim();
      if (clean === "") throw new Error("Orbit: the folder path is empty.");
      const source: BrainSource = {
        id: `brain-src-${++counter}`,
        path: clean,
        enabled: false,
        includeDocuments: false,
        status: "idle",
        noteCount: 0,
        lastSyncAt: null,
        skippedCount: 0,
        errorCode: null,
      };
      sources = [...sources, source];
      changed("created", source.id);
      return source;
    },
    async syncSource(id) {
      const found = sources.find((source) => source.id === id);
      if (!found) throw orbitNotFound("brain", id);
      if (!found.enabled) {
        throw new OrbitApiError(409, "source_disabled", "Turn the source on before Orbit reads it.");
      }
      // The mock has no folder. A folder that is missing in the seed stays missing.
      const synced: BrainSource =
        found.status === "missing" ? found : { ...found, status: "synced", lastSyncAt: now() };
      sources = sources.map((source) => (source.id === id ? synced : source));
      changed("updated", id);
      return synced;
    },
    async updateSource(id, patch) {
      const found = sources.find((source) => source.id === id);
      if (!found) throw orbitNotFound("brain", id);
      const enabled = patch.enabled ?? found.enabled;
      const base: BrainSource = {
        ...found,
        enabled,
        includeDocuments: patch.includeDocuments ?? found.includeDocuments,
      };
      // Like the server: on ends synced (the mock has no folder to wait for), off forgets what it learned.
      const next: BrainSource =
        enabled === found.enabled
          ? base
          : enabled
            ? found.status === "missing"
              ? base
              : { ...base, status: "synced", lastSyncAt: now(), errorCode: null }
            : { ...base, status: "idle", noteCount: 0, lastSyncAt: null, skippedCount: 0, errorCode: null };
      if (found.enabled && !enabled) {
        nodes = nodes.filter((node) => node.sourceId !== id);
      }
      sources = sources.map((source) => (source.id === id ? next : source));
      changed("updated", id);
      return next;
    },
    async removeSource(id) {
      if (!sources.some((source) => source.id === id)) throw orbitNotFound("brain", id);
      nodes = nodes.filter((node) => node.sourceId !== id);
      sources = sources.filter((source) => source.id !== id);
      changed("deleted", id);
    },
    screenMemory: async () => screenMemories,
    async forgetScreenMemory(appKey) {
      const normalized = appKey.trim().toLowerCase();
      screenMemories = screenMemories.filter((entry) => entry.appKey !== normalized);
      changed("deleted", normalized);
    },
  };
}
