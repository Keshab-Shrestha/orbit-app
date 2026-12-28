// ADR-114. The rules of a workflow as a graph. A step may name the steps it waits for (`dependsOn`). A step with no `dependsOn` waits for the
// step before it, so every workflow that exists today keeps its order. These are pure rules: nothing here starts a run or reads a store.

/** The most steps of one workflow (the store allows positions 0 to 7). */
export const MAX_GRAPH_STEPS = 8;

export interface GraphStep {
  readonly id: string;
  /** Ids of the steps that must finish well first. Absent means "the step before this one". An empty list means "start at once". */
  readonly dependsOn?: ReadonlyArray<string>;
}

export type GraphIssue =
  | { readonly kind: "too_many_steps"; readonly count: number }
  | { readonly kind: "duplicate_id"; readonly id: string }
  | { readonly kind: "unknown_dependency"; readonly id: string; readonly dependsOn: string }
  | { readonly kind: "self_dependency"; readonly id: string }
  | { readonly kind: "cycle"; readonly ids: ReadonlyArray<string> };

/** The ids each step waits for. A step with no `dependsOn` waits for the one before it. Repeated ids are removed. */
export function effectiveDependencies(steps: ReadonlyArray<GraphStep>): ReadonlyMap<string, ReadonlyArray<string>> {
  const result = new Map<string, ReadonlyArray<string>>();
  steps.forEach((step, index) => {
    const declared = step.dependsOn ?? (index === 0 ? [] : [steps[index - 1]!.id]);
    result.set(step.id, [...new Set(declared)]);
  });
  return result;
}

/** Every problem that stops a graph from running. An empty list means the graph is valid. */
export function graphIssues(steps: ReadonlyArray<GraphStep>): ReadonlyArray<GraphIssue> {
  const issues: GraphIssue[] = [];
  if (steps.length > MAX_GRAPH_STEPS) issues.push({ kind: "too_many_steps", count: steps.length });
  const seen = new Set<string>();
  for (const step of steps) {
    if (seen.has(step.id)) issues.push({ kind: "duplicate_id", id: step.id });
    seen.add(step.id);
  }
  const deps = effectiveDependencies(steps);
  for (const [id, list] of deps) {
    for (const dependsOn of list) {
      if (dependsOn === id) issues.push({ kind: "self_dependency", id });
      else if (!seen.has(dependsOn)) issues.push({ kind: "unknown_dependency", id, dependsOn });
    }
  }
  // A step is placed once all its steps are placed. The steps that are never placed are on a cycle or wait for one.
  const placed = new Set<string>();
  let progress = true;
  while (progress) {
    progress = false;
    for (const [id, list] of deps) {
      if (placed.has(id) || !list.every((dep) => placed.has(dep) || !seen.has(dep) || dep === id)) continue;
      placed.add(id);
      progress = true;
    }
  }
  const stuck = [...deps.keys()].filter((id) => !placed.has(id));
  if (stuck.length > 0) issues.push({ kind: "cycle", ids: stuck });
  return issues;
}

/** The layer of each step: 0 for a step with no steps to wait for, else one more than its deepest dependency. Steps in one layer can run together. */
export function layers(steps: ReadonlyArray<GraphStep>): ReadonlyMap<string, number> {
  const deps = effectiveDependencies(steps);
  const layer = new Map<string, number>();
  const visit = (id: string, path: ReadonlySet<string>): number => {
    const known = layer.get(id);
    if (known !== undefined) return known;
    if (path.has(id)) return 0;
    const next = new Set(path).add(id);
    const depth = Math.max(-1, ...(deps.get(id) ?? []).filter((dep) => deps.has(dep) && dep !== id).map((dep) => visit(dep, next))) + 1;
    layer.set(id, depth);
    return depth;
  };
  for (const id of deps.keys()) visit(id, new Set());
  return layer;
}

/** Pairs of steps with no path between them. They can run at the same time, so they must not write in the same place (ADR-111). */
export function concurrentPairs(steps: ReadonlyArray<GraphStep>): ReadonlyArray<readonly [string, string]> {
  const deps = effectiveDependencies(steps);
  const ancestors = new Map<string, Set<string>>();
  const collect = (id: string, path: ReadonlySet<string>): Set<string> => {
    const known = ancestors.get(id);
    if (known !== undefined) return known;
    const result = new Set<string>();
    if (!path.has(id)) {
      const next = new Set(path).add(id);
      for (const dep of deps.get(id) ?? []) {
        if (!deps.has(dep) || dep === id) continue;
        result.add(dep);
        for (const inherited of collect(dep, next)) result.add(inherited);
      }
    }
    ancestors.set(id, result);
    return result;
  };
  const ids = [...deps.keys()];
  const pairs: Array<readonly [string, string]> = [];
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const a = ids[i]!;
      const b = ids[j]!;
      if (!collect(a, new Set()).has(b) && !collect(b, new Set()).has(a)) pairs.push([a, b]);
    }
  }
  return pairs;
}

/** The nodes that each step hangs below on the canvas: the ids it waits for, or "trigger" for a step that starts at once. */
export function linkSources(steps: ReadonlyArray<GraphStep>, triggerId = "trigger"): ReadonlyMap<string, ReadonlyArray<string>> {
  const known = new Set(steps.map((step) => step.id));
  const sources = new Map<string, ReadonlyArray<string>>();
  for (const [id, list] of effectiveDependencies(steps)) {
    const valid = list.filter((dep) => known.has(dep) && dep !== id);
    sources.set(id, valid.length > 0 ? valid : [triggerId]);
  }
  return sources;
}

/**
 * Rule A of ADR-114: steps that can run at the same time must use agents without folder grants, because two runs in one folder can
 * overwrite each other (ADR-111). `isWriter` says whether the agent of a step has folder grants. The first offending pair, or null.
 * A step whose agent is unknown (a draft) is not a writer here: it cannot run yet.
 */
export function parallelWriterPair(
  steps: ReadonlyArray<GraphStep>,
  isWriter: (stepId: string) => boolean,
): readonly [string, string] | null {
  if (graphIssues(steps).length > 0) return null;
  for (const pair of concurrentPairs(steps)) {
    if (isWriter(pair[0]) || isWriter(pair[1])) return pair;
  }
  return null;
}

export type GraphStepStatus = "active" | "done" | "stopped";

export type GraphAdvance =
  | { readonly kind: "start"; readonly ids: ReadonlyArray<string> }
  | { readonly kind: "wait" }
  | { readonly kind: "stop"; readonly id: string }
  | { readonly kind: "complete" };

/**
 * What the runner does next. `status` holds the state of each step that has started. A step that has not started has no entry.
 * A step starts when every step it waits for is done, so steps with no path between them start together.
 * A step that failed or was stopped halts the run, as in ADR-080: nothing new starts, and the run reports the stop.
 * A graph with an issue never starts anything: it reports a stop on the first step.
 */
export function nextGraphAdvance(steps: ReadonlyArray<GraphStep>, status: ReadonlyMap<string, GraphStepStatus>): GraphAdvance {
  if (steps.length === 0) return { kind: "complete" };
  if (graphIssues(steps).length > 0) return { kind: "stop", id: steps[0]!.id };
  const stopped = steps.find((step) => status.get(step.id) === "stopped");
  if (stopped !== undefined) return { kind: "stop", id: stopped.id };
  const deps = effectiveDependencies(steps);
  const ready = steps
    .filter((step) => !status.has(step.id) && (deps.get(step.id) ?? []).every((dep) => status.get(dep) === "done"))
    .map((step) => step.id);
  if (ready.length > 0) return { kind: "start", ids: ready };
  if (steps.every((step) => status.get(step.id) === "done")) return { kind: "complete" };
  return { kind: "wait" };
}
