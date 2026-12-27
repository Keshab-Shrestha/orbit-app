import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/http";
import { embed } from "./localEmbeddings.ts";

type Hit = {
  updated_at: number;
  revision?: number;
  id: string;
  body: string;
  title: string;
  score: number;
};

function terms(text: string) {
  const tokens =
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  return new Set(
    tokens.filter(
      (word) =>
        !/^(?:and|the|for|are|explain|about|how|why|what|when|have|does|did|which|that|from|with|than|can|could|would|should|might|give|please|answer|example|examples|one|two|sentence|sentences|concise|short|briefly|words|your|this|using|use|work|better|keep)$/.test(
          word,
        ),
    ),
  );
}

// Do not reward an old question for echoing today's question. Score the
// actual answer, without historical citations or search metadata.
function passages(body: string) {
  const content = body.startsWith("Chat research · ")
    ? body.split("\n\n").slice(2).join("\n\n")
    : body;
  const answer = content
    .split("\nSearch references\n")[0]!
    .replace(/\[M\d+\]/g, "")
    .trim();
  const parts: string[] = [];
  for (const section of answer.split(/\n+|(?<=[.!?])\s+/u)) {
    for (let i = 0; i < section.length; i += 500) {
      const text = section.slice(i, i + 500).trim();
      const last = parts.length - 1;
      if (!text) continue;
      if (last >= 0 && parts[last]!.length + text.length < 320) parts[last] += " " + text;
      else parts.push(text);
    }
  }
  return parts;
}

type Passage = { hit: Hit; text: string; tokens: Set<string> };
type Evidence = Passage & { vector: number[]; rank: number };
function similarity(a: number[], b: number[]) {
  return a.reduce((sum, x, i) => sum + x * b[i]!, 0);
}

export const selectEvidence = Effect.fn("chatRecall.selectEvidence")(function* (
  query: string,
  hits: Hit[],
) {
  const asked = terms(query);
  const chunks: Passage[] = hits.flatMap((hit) =>
    passages(hit.body).map((text) => ({ hit, text, tokens: terms(text) })),
  );
  // Prefer specific terms over vocabulary shared by most candidate notes.
  const weights = new Map(
    [...asked].map((term) => {
      const count = new Set(chunks.filter((c) => c.tokens.has(term)).map((c) => c.hit.id)).size;
      return [term, count ? 1 + Math.log(hits.length / count) : 0] as const;
    }),
  );
  const total = [...weights.values()].reduce((a, b) => a + b, 0);
  const scored: Evidence[] = [];
  for (let i = 0; i < chunks.length; i += 12) {
    const batch = chunks.slice(i, i + 12);
    const [q, ...vectors] = yield* embed([query, ...batch.map((c) => c.text)], true).pipe(
      Effect.provide(FetchHttpClient.layer),
    );
    if (!q) continue;
    for (const [j, c] of batch.entries()) {
      const vector = vectors[j];
      if (!vector) continue;
      const score = similarity(q, vector);
      const matched = [...asked].filter((term) => c.tokens.has(term));
      const coverage = matched.reduce((sum, t) => sum + weights.get(t)!, 0) / (total || 1);
      // Strong paraphrases can qualify without any shared tokens.
      if (score < 0.76 && (score < 0.63 || coverage < 0.35)) continue;
      const rank = score * 0.65 + coverage * 0.3 + c.hit.score * 0.05;
      scored.push({ ...c, vector, rank });
    }
  }
  const chosen: Evidence[] = [];
  const covered = new Set<string>();
  for (const candidate of scored.sort((a, b) => b.rank - a.rank)) {
    const { hit, tokens, vector, rank } = candidate;
    if (chosen.length && rank < chosen[0]!.rank - 0.12) break;
    if (chosen.some((c) => c.hit.id === hit.id || similarity(c.vector, vector) > 0.89)) continue;
    const addsDetail = [...asked].some((t) => tokens.has(t) && !covered.has(t));
    if (
      chosen.length &&
      !addsDetail &&
      !/\b(compare|contrast|examples|multiple|alternatives|differences)\b/i.test(query)
    )
      continue;
    chosen.push(candidate);
    for (const t of tokens) covered.add(t);
    if (chosen.length === 3) break;
  }
  return chosen;
});
