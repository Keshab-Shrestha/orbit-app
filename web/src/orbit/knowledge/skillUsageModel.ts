import type { TaskRun } from "@orbit/contracts";

/** A run appears only when Orbit actually included this skill's text in that run. */
export function runsBySkill(runs: readonly TaskRun[]): ReadonlyMap<string, readonly TaskRun[]> {
  const usage = new Map<string, TaskRun[]>();
  for (const run of [...runs].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))) {
    const ids = new Set(run.skillContext?.included.map((skill) => skill.id));
    for (const id of ids) {
      const previous = usage.get(id);
      if (previous) previous.push(run);
      else usage.set(id, [run]);
    }
  }
  return usage;
}
