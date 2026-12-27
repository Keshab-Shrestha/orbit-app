import type { MemoryFact } from "../api";

export type MemoryFilter = "all" | "fact" | "episode" | "note";

export const MEMORY_FILTERS: ReadonlyArray<{ readonly id: MemoryFilter; readonly label: string }> =
  [
    { id: "all", label: "All" },
    { id: "fact", label: "Facts" },
    { id: "episode", label: "Episodes" },
    { id: "note", label: "Notes" },
  ];

export function countByKind(rows: ReadonlyArray<MemoryFact>): Record<MemoryFilter, number> {
  const count = (kind: MemoryFact["kind"]) => rows.filter((row) => row.kind === kind).length;
  return { all: rows.length, fact: count("fact"), episode: count("episode"), note: count("note") };
}

/** Rows of one kind (or all) whose text or source holds the query. */
export function filterMemory(
  rows: ReadonlyArray<MemoryFact>,
  filter: MemoryFilter,
  query: string,
): ReadonlyArray<MemoryFact> {
  const needle = query.trim().toLowerCase();
  return rows.filter(
    (row) =>
      (filter === "all" || row.kind === filter) &&
      (needle === "" ||
        row.text.toLowerCase().includes(needle) ||
        row.source.toLowerCase().includes(needle)),
  );
}

/** Text longer than this is cut to two lines until the owner opens it. */
export const LONG_TEXT = 170;

export const MEMORY_PAGE_TITLE = "Memory";
export const MEMORY_PAGE_DESCRIPTION =
  "Search your notes and facts or select a node to see its connections.";

// Compare locally, only while the owner reviews a suggestion. Word overlap
// suggests a comparison, never a merge or a decision about which fact is true.
export function compareFacts(text: string, rows: readonly MemoryFact[]) {
  const normalize = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ");
  const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
  const words = (s: string) =>
    new Set(
      Array.from(segmenter.segment(s.toLowerCase()))
        .filter(
          (part) =>
            part.isWordLike &&
            part.segment.length >= 2 &&
            !/^(the|and|for|with|that|this|from|user|prefers|are|to|is|of|in|on|my|an|as)$/.test(
              part.segment,
            ),
        )
        .map((part) => part.segment),
    );
  const target = normalize(text);
  const query = words(target);
  return rows
    .flatMap<{ row: MemoryFact; exact: boolean; score: number }>((row) => {
      if (row.kind === "episode") return [];
      const saved = normalize(row.text);
      const exact = saved === target;
      if (!exact && (query.size < 2 || saved.length > 8192)) return [];
      if (exact) return [{ row, exact, score: 2 }];
      const terms = words(saved);
      let shared = 0;
      for (const term of query) if (terms.has(term)) shared++;
      const score = (2 * shared) / (terms.size + query.size);
      return shared >= 2 && score >= 0.5 ? [{ row, exact, score }] : [];
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
}
