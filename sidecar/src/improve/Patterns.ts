// @effect-diagnostics nodeBuiltinImport:off -- Stable SHA-256 fingerprints for evidence sets.
import type { LearningPattern, LearningSample } from "@orbit/shared/agentPerformance";
import { createHash } from "node:crypto";

const causes = [
  [
    "Missing coverage",
    /\b(skipped|incomplete|omitted|missed|missing (?:files?|folders?|sections?|rows?))\b/i,
    "List the required deliverables before starting. Reconcile the final output with that list and identify anything missing.",
  ],
  [
    "Formatting",
    /\b(format(?:ting)?|columns?|headings?|layout|markdown|order of)\b/i,
    "Check the structure, ordering and formatting of the final output against the requested example.",
  ],
  [
    "Input validation",
    /\b(validation|missing field|type mismatch|invalid (?:request|input))\b/i,
    "Validate required inputs and types before acting. Report missing inputs precisely.",
  ],
  [
    "Handoff",
    /\b(handoff|duplicate delegation|wrong agent|duplicated work)\b/i,
    "Before delegating, check who already owns each deliverable. Reuse open assignments and reconcile returned results.",
  ],
  [
    "Scope",
    /\b(unrequested|unrelated|out of scope|unnecessary changes|overwrote)\b/i,
    "Identify the allowed changes before editing. Review the final changes for unrelated edits and preserve independent work.",
  ],
  [
    "Accuracy",
    /\b(incorrect|inaccurate|hallucinat\w*|wrong (?:answer|translation|number)|citations?)\b/i,
    "Check factual claims against available source material and mark uncertain claims explicitly.",
  ],
  [
    "Failed verification",
    /\b(verification|regression|assertion|failed check)\b/i,
    "Check the final result against each acceptance criterion. Respect any limits on running checks and state what remains unverified.",
  ],
] as const;
const generic: Record<string, string> = {
  "Changes requested":
    "Review each requested correction alongside the original requirements before handing the result back.",
  "Low rating": "Check the final deliverable against the stated goal and call out any remaining limitations.",
  "Incomplete task":
    "Break the task into verifiable steps. Record completed work and the exact blocker before handing off.",
};
export function correction(note: string, issue: string | null, negative: boolean, revised: boolean) {
  if (
    !negative &&
    !revised &&
    !/\b(?:please fix|should have|you missed|correction|instead of|do not|incorrect)\b/i.test(note)
  )
    return null;
  return (
    causes.find(([, match]) => match.test(note))?.[0] ??
    (issue === "Invalid request"
      ? "Input validation"
      : (issue ?? (negative ? "Incomplete task" : "Changes requested")))
  );
}
export function reviewPatterns(rows: LearningSample[]) {
  const groups = new Map<string, LearningSample[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.project, row.agent, row.category]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const patterns: LearningPattern[] = [];
  for (const [scope, group] of groups) {
    const unique = new Map<string, LearningSample>();
    for (const row of group.sort((a, b) => b.started - a.started || a.task.localeCompare(b.task))) {
      if (!unique.has(row.root)) unique.set(row.root, row);
    }
    const independent = [...unique.values()];
    const candidates = new Map<string, LearningSample[]>();
    for (const row of independent) {
      const label =
        row.issue ??
        (row.first && row.verified && row.approved && row.recipe ? "Verified · " + row.recipe : null);
      if (!label) continue;
      const set = candidates.get(label) ?? [];
      set.push(row);
      candidates.set(label, set);
    }
    for (const [issue, groupRows] of candidates) {
      const positive = issue.startsWith("Verified · ");
      if (groupRows.length < (positive ? 3 : 2)) continue;
      if (positive && groupRows.length / independent.length < 0.7) continue;
      const match = groupRows[0]!.skills.filter(
        (s) =>
          s.revision &&
          groupRows.every((row) => row.skills.some((v) => v.id === s.id && v.revision === s.revision)),
      );
      const skills = match.map((s) => s.id);
      const guidance = positive
        ? "When applicable to this project and permitted by the task, consider the previously successful check “" +
          groupRows[0]!.recipe +
          "”. Confirm it is still appropriate. Never run a check the user excluded."
        : (causes.find(([name]) => name === issue)?.[2] ?? generic[issue]);
      if (!guidance) continue;
      const evidence = groupRows.slice(0, 10).map((row) => row.task);
      const id = createHash("sha256")
        .update(JSON.stringify([scope, issue, skills, guidance, independent]))
        .digest("hex");
      patterns.push({
        id,
        evidence,
        occurrences: groupRows.length,
        all: independent.length,
        issue,
        guidance,
        positive,
        skills,
      });
    }
  }
  return patterns
    .sort((a, b) => Number(a.positive) - Number(b.positive) || b.evidence.length - a.evidence.length)
    .slice(0, 40);
}
