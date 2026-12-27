import { concurrentPairs, effectiveDependencies, graphIssues } from "@orbit/shared/workflowGraph";
import { requirementsForStep, workflowKey } from "@orbit/shared/workflowPlan";
import type { Agent, WorkflowStep, WorkflowRunRecord } from "../api/types";
export type Insight = {
  agent: string | null;
  reason: string | null;
  ms: number | null;
  samples: number;
  tokens: number | null;
  faster: string | null;
  repeated: string[];
};
export type Insights = { steps: Insight[]; usage: { task: string; tokens: number | null }[] };
export function graphKey(steps: readonly WorkflowStep[]) {
  const deps = effectiveDependencies(steps);
  return JSON.stringify(
    steps.map((s) => [s.id, s.agentId, s.prompt, [...(deps.get(s.id) ?? [])].sort()]),
  );
}
export function requestKey(steps: readonly WorkflowStep[]) {
  return JSON.stringify(steps.map((s) => workflowKey(s.prompt.replace(/^Orbit check:.*$/gm, ""))));
}
export function versions(history: readonly WorkflowRunRecord[]) {
  const result = new Map<string, { steps: readonly WorkflowStep[]; runs: WorkflowRunRecord[] }>();
  for (const r of history) {
    if (!r.executedSteps?.length || r.result === "active" || r.result === "skipped") continue;
    const key = graphKey(r.executedSteps);
    if (!result.has(key)) result.set(key, { steps: r.executedSteps, runs: [] });
    result.get(key)!.runs.push(r);
  }
  return [...result.values()];
}
export function timing(ms: number) {
  return ms < 60000
    ? Math.max(1, Math.round(ms / 1000)) + "s"
    : Math.round(ms / 6000) / 10 + " min";
}
export function performanceSummary(runs: readonly WorkflowRunRecord[], usage: Insights["usage"]) {
  const good = runs.filter((r) => r.result === "ok" && !r.cancelledSteps?.length);
  const times = good.flatMap((r) => (r.durationMs === null ? [] : [r.durationMs]));
  const tokens = new Map(usage.map((u) => [u.task, u.tokens]));
  const measured = good.flatMap((r) => {
    const counts = r.stepTasks?.map((id) => (id ? tokens.get(id) : null)) ?? [];
    if (
      !counts.length ||
      counts.length !== r.executedSteps?.length ||
      counts.some((n) => n == null)
    )
      return [];
    return [counts.reduce<number>((sum, n) => sum + (n ?? 0), 0)];
  });
  const mean = (ns: number[]) => Math.round(ns.reduce((sum, v) => sum + v, 0) / ns.length);
  function trend(ns: number[]) {
    if (ns.length < 6) return "";
    const before = mean(ns.slice(3, 6));
    const change = before ? Math.round(100 * (mean(ns.slice(0, 3)) / before - 1)) : 0;
    return before ? " (" + (change > 0 ? "+" : "") + change + "% last 3 vs prior 3)" : "";
  }
  return [
    good.length + "/" + runs.length + " succeeded",
    times.length ? timing(mean(times)) + " average" + trend(times) : "No timed successes",
    measured.length
      ? mean(measured).toLocaleString() +
        " main-agent tokens/run · " +
        measured.length +
        " metered" +
        trend(measured)
      : "Tokens unavailable",
  ].join(" · ");
}
export function estimate(steps: readonly WorkflowStep[], stats: Insight[]) {
  const deps = effectiveDependencies(steps);
  const finish = new Map<string, number>();
  let tokens = 0,
    allTokens = true;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!,
      stat = stats[i];
    const start = Math.max(0, ...(deps.get(step.id) ?? []).map((id) => finish.get(id) ?? NaN));
    finish.set(step.id, start + (stat?.ms ?? NaN));
    if (stat?.tokens == null) allTokens = false;
    else tokens += stat.tokens;
  }
  const duration = Math.max(...finish.values());
  return [
    Number.isFinite(duration) ? timing(duration) : null,
    allTokens ? Math.round(tokens).toLocaleString() + " tokens" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
export function parallelPair(steps: readonly WorkflowStep[], index: number) {
  return steps.map((s, i) => {
    if (i === index + 1) return { ...s, dependsOn: index ? [steps[index - 1]!.id] : [] };
    if (i === index + 2) return { ...s, dependsOn: [steps[index]!.id, steps[index + 1]!.id] };
    return s;
  });
}
export function reviewIssue(steps: readonly WorkflowStep[], agents: readonly Agent[]) {
  if (!steps.length || steps.length > 8 || graphIssues(steps).length)
    return "Review the step dependencies.";
  const parallel = new Set(concurrentPairs(steps).flat());
  const outputs = new Set<string>();
  for (const step of steps) {
    const agent = agents.find((a) => a.id === step.agentId);
    if (!agent) return "Choose an available agent for every step.";
    if (!step.prompt.trim() || step.prompt.length > 20000)
      return "Each step needs instructions of up to 20,000 characters.";
    const rule = requirementsForStep(step.prompt);
    if (parallel.has(step.id) && (agent.folderGrants.length || rule.files.length))
      return "Parallel work needs read-only steps and agents without folder access.";
    if (rule.invalid || rule.files.some((file) => outputs.has(file.toLowerCase())))
      return "Use unique project-relative output paths across steps.";
    for (const file of rule.files) outputs.add(file.toLowerCase());
  }
  return null;
}
