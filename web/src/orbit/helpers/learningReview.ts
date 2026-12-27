import type { LearningPattern, LearningReview, LearningSample } from "@orbit/shared/agentPerformance";
import type { Improvement, OrbitApi } from "../api";

export async function readReview(signal?: AbortSignal): Promise<LearningReview> {
  const response = await fetch("/api/rag/learning-review", {
    cache: "no-store",
    redirect: "error",
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error("Learning evidence is unavailable.");
  return response.json();
}
async function fingerprint(body: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body.trim()));
  return Array.from(new Uint8Array(bytes), (value) => value.toString(16).padStart(2, "0")).join("");
}
export function scope(row: LearningSample) {
  return JSON.stringify([row.agent, row.project, row.category, row.instance, row.model]);
}
function contains(body: string, guidance: string) {
  return body.toLowerCase().replace(/\s+/g, " ").includes(guidance.toLowerCase().replace(/\s+/g, " "));
}
export function priorDecision(pattern: LearningPattern, agent: string, items: readonly Improvement[]) {
  return items.some((item) => {
    if (item.target !== agent && !pattern.skills.includes(item.target)) return false;
    if (
      !contains(item.newText, pattern.guidance) &&
      !item.evidence.some((id) => pattern.evidence.includes(id))
    )
      return false;
    if (item.state === "proposed" || (item.state === "applied" && contains(item.newText, pattern.guidance)))
      return true;
    return pattern.evidence.some((id) => item.evidence.includes(id));
  });
}
export async function prepareLearning(api: OrbitApi, id: string, kind: "soul" | "skill", skillId?: string) {
  const [report, items] = await Promise.all([readReview(), api.improvements.list()]);
  const pattern = report.patterns.find((p) => p.id === id);
  const row = report.rows.find((r) => r.task === pattern?.evidence[0]);
  if (!pattern || !row) throw new Error("The evidence changed. Refresh the learning review.");
  if (priorDecision(pattern, row.agent, items))
    throw new Error("This evidence already has a proposal or decision.");
  let target: string;
  let old: string;
  if (kind === "skill") {
    if (!skillId || !skillId.startsWith("own:") || !pattern.skills.includes(skillId))
      throw new Error("No editable skill was shared across these runs.");
    const skill = await api.skills.get(skillId);
    if (
      !skill ||
      skill.source !== "own" ||
      skill.readOnly ||
      skill.archived ||
      skill.appliedMerge ||
      skill.mergedBody ||
      !skill.agentIds.includes(row.agent)
    )
      throw new Error("The skill or its assignments changed. Review it in Library.");
    if ((await fingerprint(skill.body)) !== row.skills.find((s) => s.id === skill.id)?.revision)
      throw new Error("The skill changed since those runs.");
    target = skill.id;
    old = skill.body;
  } else {
    const agent = (await api.agents.list()).find((a) => a.id === row.agent);
    if (!agent) throw new Error("The agent is no longer available.");
    if (
      report.rows.some(
        (r) => pattern.evidence.includes(r.task) && r.soul !== null && r.soul !== agent.soulVersion,
      )
    )
      throw new Error("Agent instructions have changed since those runs.");
    target = agent.id;
    old = agent.soul;
  }
  if (contains(old, pattern.guidance)) throw new Error("These instructions already include this guidance.");
  const qualifier = row.category === "other" ? "" : "For " + row.category + " tasks, ";
  const text =
    old.trimEnd() +
    "\n\n" +
    (qualifier
      ? qualifier + pattern.guidance[0]!.toLowerCase() + pattern.guidance.slice(1)
      : pattern.guidance);
  return api.improvements.propose({
    kind,
    target,
    expectedText: old,
    text,
    evidence: pattern.evidence,
    why:
      pattern.issue +
      " · " +
      pattern.occurrences +
      " independent examples in the same project and work category. " +
      (pattern.positive
        ? "Preserve a repeated first-pass verification procedure."
        : "Aim to reduce recurring corrections.") +
      " This change is shared across projects. Review its applicability before approving.",
  });
}

export type Comparison = {
  before: LearningSample[];
  after: LearningSample[];
  paired: LearningSample[];
  baseline: LearningSample[];
  keys: string[];
};
export async function compare(
  item: Improvement,
  rows: LearningSample[],
  trial?: { start: number; keys: string[] },
): Promise<Comparison> {
  const applied = item.decidedAt;
  const empty = { before: [], after: [], paired: [], baseline: [], keys: [] };
  if (!applied || item.state !== "applied") return empty;
  const [oldHash, newHash] =
    item.kind === "skill"
      ? await Promise.all([fingerprint(item.oldText), fingerprint(item.newText)])
      : ["", ""];
  const seeds = rows.filter(
    (r) =>
      item.evidence.includes(r.task) &&
      (item.kind === "soul" ? r.agent === item.target : r.skills.some((s) => s.id === item.target)),
  );
  const allowed = new Set(trial?.keys ?? seeds.map(scope));
  const keyed = trial !== undefined || seeds.length > 0;
  const before: LearningSample[] = [],
    after: LearningSample[] = [];
  const seen = new Set<string>();
  const priorRoots = new Set(
    rows.filter((r) => r.started < (trial?.start ?? applied)).map((r) => JSON.stringify([r.project, r.root])),
  );
  const order = rows.slice().sort((a, b) => b.started - a.started || a.task.localeCompare(b.task));
  for (const row of order) {
    if (keyed && !allowed.has(scope(row))) continue;
    if (item.kind === "soul" ? row.agent !== item.target : !row.skills.some((s) => s.id === item.target))
      continue;
    const root = JSON.stringify([row.project, row.root]);
    if (seen.has(root)) continue;
    seen.add(root);
    const prior = row.ended < applied;
    if (!prior && (priorRoots.has(root) || row.started < (trial?.start ?? applied))) continue;
    if (item.kind === "skill") {
      const version = row.skills.find((s) => s.id === item.target)?.revision;
      if (version !== (prior ? oldHash : newHash)) continue;
    } else {
      if (item.appliedVersion === null || row.soul !== item.appliedVersion - (prior ? 1 : 0)) continue;
    }
    (prior ? before : after).push(row);
  }
  const baseline: LearningSample[] = [],
    paired: LearningSample[] = [];
  const keys = [...new Set(before.map(scope))];
  for (const key of keys) {
    const left = before.filter((r) => scope(r) === key),
      right = after.filter((r) => scope(r) === key);
    const n = Math.min(left.length, right.length);
    baseline.push(...left.slice(0, n));
    paired.push(...right.slice(0, n));
  }
  return { before, after, paired, baseline, keys };
}
export function measures(rows: LearningSample[]) {
  const mean = (numbers: Array<number | null>) => {
    const recorded = numbers.filter((n): n is number => n !== null);
    return recorded.length ? Math.round(recorded.reduce((s, n) => s + n, 0) / recorded.length) : null;
  };
  return {
    n: rows.length,
    good: rows.filter((r) => r.approved && !r.issue).length,
    first: rows.filter((r) => r.first).length,
    verified: rows.filter((r) => r.verified).length,
    help: rows.filter((r) => r.intervention).length,
    failed: rows.filter((r) => r.failed).length,
    tokens: mean(rows.map((r) => r.tokens)),
    duration: mean(rows.map((r) => r.duration)),
  };
}
export function finding(comparison: Comparison) {
  const before = measures(comparison.baseline),
    after = measures(comparison.paired);
  const change = after.n ? Math.round(((after.good - before.good) * 100) / after.n) : 0;
  const enough = after.n >= 3;
  const decline = enough && change <= -20;
  const revert = decline && after.failed >= 2 && after.failed > before.failed;
  const message = !enough
    ? "Collecting evidence. Three matched pairs are needed."
    : decline
      ? "Results declined. Review this change for rollback."
      : change >= 20
        ? "Results improved. Consider keeping this version."
        : "No clear improvement yet.";
  return { before, after, change, enough, revert, message };
}
