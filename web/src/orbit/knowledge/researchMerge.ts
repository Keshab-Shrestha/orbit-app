import { newContent } from "./noteMerge";
import type { BrainNode } from "../api";
import { localVectors } from "./localVectors";

const strip = (text: string) => text.replace(/\s*\[M\d+\]/g, "").trim();
const key = (text: string) =>
  strip(text)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const header = /^Chat research · \d{4}-\d{2}-\d{2}\n\n/;

function split(body: string) {
  const [question = "", ...rest] = body.replace(header, "").split("\n\n");
  return { question, answer: rest.join("\n\n") };
}

function intent(question: string) {
  return question
    .split(/(?<=[?？])\s+|\n/)[0]!
    .replace(/\s+(?:in|under) \d+ words\.?$/i, "")
    .trim()
    .slice(0, 2000);
}

function similarity(a: Float32Array, b: Float32Array) {
  return a.reduce((sum, x, i) => sum + x * b[i]!, 0);
}
function terms(s: string) {
  return new Set(
    key(s)
      .split(" ")
      .filter(
        (w) =>
          w.length > 2 &&
          !/^(?:the|and|for|how|why|what|your|can|are|does|might|would|when|with|than|which|this|that|use|using|from|explain|give|please|could|about|should|into|one|two|answer|sentence|words)$/.test(
            w,
          ),
      ),
  );
}

// Only auto-captured research is eligible. The graph is oldest first, so ties
// reuse the original node even when a previous build made duplicate copies.
async function match(nodes: readonly BrainNode[], question: string, signal: AbortSignal) {
  const target = intent(question);
  const existing = nodes
    .filter((n) => n.kind === "note" && header.test(n.body))
    .map((node) => ({ node, q: intent(split(node.body).question) }))
    .filter((row) => row.q);
  const exact = existing.find((row) => key(row.q) === key(target));
  if (exact || !existing.length || !target) return exact?.node;
  const unique = [...new Set(existing.map((row) => row.q))];
  const [query, ...vectors] = await localVectors([target, ...unique], signal).catch(() => []);
  if (!query) return undefined;
  const wanted = terms(target);
  let best: BrainNode | undefined;
  let high = 0;
  for (const [index, q] of unique.entries()) {
    const codes = (s: string) => s.match(/\b[\w-]*\d[\w-]*\b/g)?.join(" ") ?? "";
    if (codes(q) !== codes(target)) continue;
    const score = similarity(query!, vectors[index]!);
    const tags = terms(q);
    const shared = [...wanted].filter((t) => tags.has(t)).length;
    const overlap = shared / Math.max(1, Math.min(tags.size, wanted.size));
    if (score < 0.9 && !(score >= 0.79 && shared >= 2 && overlap >= 0.5)) continue;
    const rank = score + 0.1 * overlap;
    if (rank > high) {
      best = existing.find((row) => row.q === q)?.node;
      high = rank;
    }
  }
  return best;
}

export async function mergeResearch(
  nodes: readonly BrainNode[],
  body: string,
  signal: AbortSignal,
) {
  const incoming = split(body);
  const node = await match(nodes, incoming.question, signal);
  if (!node) return { node, body };
  const suffix = newContent(node.body, incoming.answer);
  if (!suffix) return { node, body: node.body };
  const context = incoming.question === split(node.body).question ? "" : incoming.question + "\n\n";
  const merged = node.body + "\n\nUpdated · " + body.slice(16, 26) + "\n\n" + context + suffix;
  if (merged.length > 50000)
    return { node: undefined, body: body + "\n\nContinued from [[" + node.title + "]]" };
  return { node, body: merged };
}
