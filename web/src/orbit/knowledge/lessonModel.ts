import type { Skill } from "../api";
export type Lesson = {
  id: string;
  task: string;
  thread: string;
  project: string;
  verdict: string;
  recipe: string | null;
  passed: number;
  failed: number;
  started: string;
  curatedAt?: number | null;
};
type Catalog = readonly Pick<Skill, "name" | "id" | "body" | "sourceRef" | "archived">[];
export function curate(rows: readonly Lesson[], skills: Catalog) {
  const groups = new Map<string, Lesson[]>();
  for (const r of new Map(rows.map((row) => [row.id, row])).values()) {
    if (r.curatedAt === null || r.verdict !== "Verified" || !r.recipe) continue;
    const key = JSON.stringify([r.project, r.recipe]);
    const group = groups.get(key) ?? [];
    group.push(r);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap((group) => {
    const first = group[0];
    const distinct = [...new Map(group.slice().reverse().map(r=>[r.task,r])).values()];
    if (distinct.length < 2 || !first?.recipe) return [];
    const check = first.recipe;
    const match = skills.find(
      (s) =>
        group.some((r) => r.id === s.sourceRef?.taskRunId) ||
        s.body.split("\n").some((line) => line.trim() === check),
    );
    return [
      {
        first,
        check,
        match,
        count: distinct.length,
        failures: distinct.reduce((sum, r) => sum + r.failed, 0),
        counterexamples: rows.filter(
          (r) =>
            r.project === first.project && (r.verdict === "Failed" || r.verdict === "Check failed"),
        ).length,
      },
    ];
  });
}

export function overlappingSkills(skills: Catalog) {
  const seen = new Map<string, string>();
  const pairs: string[] = [];
  for (const s of skills) {
    if (s.archived || !s.body.trim()) continue;
    const key = s.body.trim().replace(/\r\n/g, "\n");
    const previous = seen.get(key);
    if (previous) pairs.push(previous + " and " + s.name);
    else seen.set(key, s.name);
  }
  return pairs;
}

// Scope decisions to the evidence. A later verified run can offer a new review.
export function reviewKey(row: Lesson) {
  return JSON.stringify([row.project, row.id, row.recipe]);
}
export function draftIssue(...parts: string[]) {
  const text = parts.join("\n");
  if (
    /(?:\b(?:password|passphrase|api[ _-]?key|secret|authorization|access[ _-]?token)\s*[:=]|-----BEGIN [^-]*PRIVATE KEY|\b(?:sk-|ghp_|github_pat_|xox[baprs]-)[\w-]{12,}|\bBearer\s+\S+|do not (?:share|recall)|don't (?:share|recall))/i.test(
      text,
    )
  )
    return "Remove private information before reviewing this skill.";
  if (/^\s*(?:allowed-tools|permissions|hooks)\s*:/im.test(text))
    return "Remove permission or hook declarations. Configure access separately.";
  if ((text.match(/^\s*```/gm)?.length ?? 0) % 2) return "Close the code block before reviewing.";
  return null;
}


export function stillSupported(source:Lesson, rows:readonly Lesson[], skills:Catalog) {
  return curate(rows,skills).some(g=>!g.match && g.first.id===source.id &&
    g.first.project===source.project && g.first.thread===source.thread &&
    g.first.task===source.task && g.check===source.recipe && g.first.curatedAt!=null);
}
