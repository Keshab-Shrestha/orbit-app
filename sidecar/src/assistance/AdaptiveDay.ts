import type { PersonalHint } from "@orbit/contracts";
import type { LearningSample } from "@orbit/shared/agentPerformance";
import type { OperationSummary } from "@orbit/shared/operation";
import { category } from "../agents/AgentEvaluation.ts";
import { clean, day, digest, hint } from "./Signals.ts";
import type { Plan } from "./DailyPlan.ts";

function typical(values: number[]) {
  const sorted = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (sorted.length < 3) return;
  return sorted[Math.floor(sorted.length / 2)]!;
}
export function estimatePlans(
  items: PersonalHint[],
  plans: Plan[],
  rows: readonly LearningSample[],
  now: number,
) {
  const history = new Map<string, Map<string, number>>();
  for (const r of rows) {
    if (
      !r.approved ||
      !r.verified ||
      r.failed ||
      r.issue ||
      !r.duration ||
      r.started < now - day * 60 ||
      r.ended > now
    )
      continue;
    const key = digest([r.project, r.agent, r.category]);
    const previous = history.get(key) ?? new Map<string, number>();
    previous.set(r.root, r.duration);
    history.set(key, previous);
  }
  const byId = new Map(plans.map((p) => [p.id, p]));
  for (const item of items) {
    if (item.topic !== "Plan" || !item.tasks?.[0]) continue;
    const plan = byId.get(item.tasks[0]);
    if (!plan) continue;
    const remaining = plan.parts.filter(
      (p) => p.dispatchState !== "completed" && !p.execution?.paused,
    );
    const estimates = remaining.map((p) =>
      typical(
        Array.from(
          history
            .get(digest([plan.project, p.agentId, category(p.title + " " + p.instructions)]))
            ?.values() ?? [],
        ),
      ),
    );
    if (!estimates.length || estimates.some((v) => !v)) continue;
    item.minutes = Math.ceil(estimates.reduce<number>((s, v) => s + (v ?? 0), 0) / 60000);
    item.why +=
      " Estimated agent time uses the median of at least three verified runs per agent and task type.";
  }
}
export function batchHints(rows: OperationSummary[], now: number, capacity: number) {
  const result: PersonalHint[] = [];
  const rates = new Map<string, number[]>();
  for (const row of rows) {
    if (
      !row.end ||
      row.end > now ||
      row.end < now - 60 * day ||
      row.verified !== row.total ||
      !row.total ||
      row.state !== "Complete"
    )
      continue;
    const key = digest([row.project, row.name]);
    const group = rates.get(key) ?? [];
    group.push(row.elapsed / row.total);
    rates.set(key, group);
  }
  for (const row of rows) {
    if ((row.end && !row.attention) || !clean(row.name)) continue;
    const rate = typical(rates.get(digest([row.project, row.name])) ?? []);
    const remaining = row.queued + row.active;
    const estimate =
      remaining && !row.paused && !row.hold && !row.attention && capacity !== 0
        ? (row.eta ?? (rate ? remaining * rate : 0))
        : 0;
    const reason =
      clean(row.recommendation) ||
      (row.paused
        ? "Dispatch paused. Resume only when ready."
        : row.active
          ? "Workers are running. Orbit will advance the approved queue."
          : "Waiting for an eligible worker.");
    const progress =
      row.done + " of " + row.total + " accepted, " + row.verified + " independently verified.";
    const details = [progress, reason];
    if (estimate)
      details.push(
        row.eta
          ? "Estimate uses this batch’s observed pace."
          : "Estimate uses three or more verified batches of the same name in this project.",
      );
    if (capacity >= 0 && row.queued > capacity)
      details.push(
        "Mac concurrency limit · " + capacity + ". Queued items will wait for capacity.",
      );
    result.push({
      ...hint(
        "Plan",
        row.project,
        { kind: "operation", id: row.id },
        row.state + " · " + clean(row.name),
        details.join(" "),
        row.attention ? 96 : row.paused ? 47 : 54,
        row.id + "|" + row.state + "|" + row.blocked,
      ),
      planKey: digest(["operation", row.id]),
      stage: row.attention ? "Now" : "Watching",
      decision: row.attention,
      progress: { done: row.done, total: row.total, verified: row.verified },
      updated: row.started,
      steps: details,
      ...(estimate ? { minutes: Math.ceil(estimate / 60000) } : {}),
    });
  }
  return result;
}
export function organize(items: PersonalHint[]) {
  const seen = new Set<string>();
  const ordered: PersonalHint[] = [];
  const names = new Map<string, PersonalHint>();
  for (const item of items.sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id))) {
    const key =
      item.planKey ??
      digest([item.project, item.topic, item.source, "id" in item.source ? null : item.id]);
    if (seen.has(key)) continue;
    seen.add(key);
    item.planKey = key;
    if (item.topic === "Plan" && item.project) {
      const normalized = item.title
        .replace(/^.*? · /, "")
        .toLowerCase()
        .normalize("NFKC")
        .replace(/\s+/g, " ")
        .trim();
      const titleKey = digest([item.project, normalized]);
      const earlier = names.get(titleKey);
      if (earlier && normalized.length >= 8) {
        item.why +=
          " A second open item has the same name in this project. Compare scope before starting.";
        earlier.why +=
          " A second open item has the same name in this project. Compare scope before starting.";
      }
      names.set(titleKey, item);
    }
    ordered.push(item);
  }
  return ordered.slice(0, 100);
}
