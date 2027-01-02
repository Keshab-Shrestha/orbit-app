import * as DateTime from "effect/DateTime";
import type { Goal, GoalPortion, ServerProvider } from "@orbit/contracts";
import type { AgentOutcome } from "@orbit/shared/agentPerformance";
import { decisionFor, recoveryGroup } from "@orbit/shared/goalProgress";
import { category } from "../agents/AgentEvaluation.ts";

export function due(part: GoalPortion) {
  const dates = [
    ...part.instructions.matchAll(
      /^\s*(?:deadline|due)(?: by| on)?\s*:?\s*(\d{4}-\d\d-\d\d)\s*$/gim,
    ),
  ];
  if (dates.length !== 1) return Infinity;
  const iso = dates[0]![1]!;
  const at = Date.parse(iso + "T23:59:59.999");
  if (!Number.isFinite(at)) return Infinity;
  const d = DateTime.toDateUtc(DateTime.makeUnsafe(at));
  return d.getFullYear() === +iso.slice(0, 4) &&
    d.getMonth() + 1 === +iso.slice(5, 7) &&
    d.getDate() === +iso.slice(8)
    ? d.getTime()
    : Infinity;
}
const remaining = (p: GoalPortion) => p.dispatchState !== "completed";
const runnable = (p: GoalPortion) =>
  p.approved &&
  !p.execution?.paused &&
  remaining(p) &&
  p.dispatchState !== "running" &&
  p.dispatchState !== "needs_attention";
const owner = (p: GoalPortion) => p.sourceAgentId ?? p.agentId;

export function priorities(parts: Goal["portions"]) {
  const children = parts.map(() => [] as number[]);
  for (const [i, p] of parts.entries())
    if (remaining(p)) for (const d of p.dependsOn ?? []) children[d]?.push(i);
  return parts.map((p, i) => {
    const downstream = new Set(children[i]);
    let deadline = due(p);
    for (const next of downstream) {
      deadline = Math.min(deadline, due(parts[next]!));
      for (const dep of children[next] ?? []) downstream.add(dep);
    }
    return { p, i, deadline, unlock: downstream.size };
  });
}

export function sweepOrder(goal: Goal) {
  if (!goal.portions.some((p) => p.execution?.audit)) return goal.portions;
  const check = goal.portions.filter((p) => !runnable(p));
  const busy = new Set(check.filter((p) => p.dispatchState === "running").map(owner));
  const ready = priorities(goal.portions).filter((row) => runnable(row.p));
  const waiting = ready.filter(({ p }) =>
    p.dependsOn?.some((d) => goal.portions[d]?.dispatchState !== "completed"),
  );
  const candidates = ready.filter((r) => !waiting.includes(r));
  const ordered = [...check];
  while (candidates.length) {
    candidates.sort(
      (a, b) =>
        a.deadline - b.deadline ||
        Number(busy.has(owner(a.p))) - Number(busy.has(owner(b.p))) ||
        b.unlock - a.unlock ||
        a.i - b.i,
    );
    const next = candidates.shift()!.p;
    busy.add(owner(next));
    ordered.push(next);
  }
  return [...ordered, ...waiting.map((r) => r.p)];
}

export function quota(provider: ServerProvider | undefined, model: string, now: number) {
  const limits = provider?.usageLimits;
  if (!limits || limits.unavailable) return;
  const age = now - Date.parse(limits.checkedAt);
  if (!(age >= 0 && age < 10 * 60000)) return;
  const aliases = provider?.models.find((m) => m.slug === model)?.aliases ?? [];
  return limits.windows
    .filter(
      (w) =>
        (!w.resetsAt || Date.parse(w.resetsAt) > now) &&
        (!w.modelIds?.length ||
          w.modelIds.includes(model) ||
          aliases.some((a) => w.modelIds?.includes(a))),
    )
    .sort((a, b) => b.usedPercent - a.usedPercent)[0];
}
export function providerCheck(provider: ServerProvider | undefined, model: string, now: number) {
  if (!provider) return null;
  if (!provider.enabled || !provider.installed || provider.auth.status === "unauthenticated")
    return "Provider unavailable. Check installation, account access and project settings before retrying.";
  const window = quota(provider, model, now);
  if (window && window.usedPercent >= 100)
    return (
      "Provider limit reached. " +
      (window.resetsAt ? "Reported reset " + window.resetsAt + ". " : "") +
      "Orbit will check again automatically."
    );
  return null;
}

type Timing = { p: GoalPortion; i: number; deadline: number; unlock: number; times: number[] };
const mins = (ms: number) => Math.max(1, Math.ceil(ms / 60000));
function simulate(rows: Timing[], slots: number, q: number, now: number) {
  const ends = new Map<number, number>();
  const loads = new Map<string, number>();
  const lanes = Array.from({ length: slots }, () => 0);
  const pending = rows
    .slice()
    .sort(
      (a, b) =>
        Number(b.p.dispatchState === "running") - Number(a.p.dispatchState === "running") ||
        a.deadline - b.deadline ||
        b.unlock - a.unlock ||
        a.i - b.i,
    );
  let late = false;
  const unresolved = new Set(rows.map((r) => r.i));
  while (pending.length) {
    let idx = -1;
    let start = Infinity;
    lanes.sort((a, b) => a - b);
    for (const [j, { p }] of pending.entries()) {
      if (p.dependsOn?.some((d) => unresolved.has(d))) continue;
      const at = Math.max(
        lanes[0]!,
        loads.get(owner(p)) ?? 0,
        ...(p.dependsOn ?? []).map((d) => ends.get(d) ?? 0),
      );
      if (at < start) {
        idx = j;
        start = at;
      }
    }
    if (idx < 0) return null;
    const { p, i, times } = pending.splice(idx, 1)[0]!;
    const duration = times[Math.floor(q * times.length)]!;
    const end = start + duration;
    ends.set(i, end);
    unresolved.delete(i);
    loads.set(owner(p), end);
    lanes[0] = end;
    if (now + end > due(p)) late = true;
  }
  return { ms: Math.max(...lanes), late };
}
export function forecast(
  goal: Goal,
  history: readonly AgentOutcome[],
  capacity: number,
  now: number,
) {
  const active = priorities(goal.portions).filter(({ p }) => remaining(p));
  const paused = active.filter(({ p }) => p.execution?.paused);
  const issues = active.filter(
    ({ p }) => p.dispatchState === "needs_attention" && !p.execution?.paused,
  );
  const held = active.filter(
    ({ p }) => runnable(p) && (p.queueReason === "workspace_busy" || !!p.checkAfter),
  );
  const running = active.filter(({ p }) => p.dispatchState === "running");
  const ready = active.filter(
    ({ p }) =>
      runnable(p) &&
      !p.queueReason &&
      !p.dependsOn?.some((d) => goal.portions[d]?.dispatchState !== "completed"),
  );
  const details = [
    active.length +
      " remaining · " +
      running.length +
      " running · " +
      ready.length +
      " ready · " +
      (active.length - running.length - ready.length - issues.length - paused.length) +
      " waiting",
  ];
  const bottleneck = active.filter((r) => r.unlock).sort((a, b) => b.unlock - a.unlock)[0];
  if (bottleneck)
    details.push(
      "Assignment #" + (bottleneck.i + 1) + " has " + bottleneck.unlock + " dependent assignments.",
    );
  const groups = new Map<string, number[]>();
  for (const { p, i } of issues) {
    const shared = recoveryGroup(p);
    const resolution = shared ?? decisionFor(p.dispatchError ?? "");
    const key = shared ?? "#" + (i + 1) + " · " + resolution;
    groups.set(key, [...(groups.get(key) ?? []), i + 1]);
  }
  for (const [label, ids] of groups)
    details.push((label.startsWith("#") ? "" : "#" + ids.join(", #") + " · ") + label);
  if (paused.length) details.push(paused.length + " stopped by the owner. No automatic restart.");
  for (const reason of new Set(held.map(({ p }) => p.dispatchError).filter(Boolean)))
    details.push("Waiting · " + reason);
  const rows = active.map((r) => {
    const { p } = r;
    const kind = category(p.title + " " + p.instructions);
    const matches = history.filter((h) => h.category === kind);
    const own = matches.filter((h) => h.agent === owner(p));
    const failures = own
      .filter((h) => h.outcome !== "provider")
      .slice(0, 3)
      .filter((h) => h.outcome === "failed").length;
    if (failures >= 2)
      details.push(
        "#" +
          (r.i + 1) +
          " · " +
          failures +
          " recent failures on similar work. Review the specialist and requirements.",
      );
    const elapsed =
      p.dispatchState === "running" && p.execution?.started
        ? Math.max(0, now - Date.parse(p.execution.started))
        : 0;
    const timings = (list: typeof matches) =>
      list
        .flatMap((h) =>
          h.outcome === "completed" && h.durationMs && h.durationMs > elapsed
            ? [h.durationMs - elapsed]
            : [],
        )
        .slice(0, 30)
        .sort((a, b) => a - b);
    const specific = timings(own);
    const times = specific.length >= 3 ? specific : timings(matches);
    return { ...r, times };
  });
  const dated = active.some((r) => Number.isFinite(r.deadline));
  const recovering = running.filter(({ p }) =>
    p.dispatchError?.startsWith("Waiting for the original provider"),
  );
  if (recovering.length)
    details.push(
      "Provider recovery in progress. Orbit will check the original provider before continuing.",
    );
  const blocked = issues.length + paused.length + held.length + recovering.length;
  let summary = active.length ? "Estimate pending" : "All assignments returned";
  if (blocked || capacity <= 0) {
    summary = groups.size
      ? groups.size + " decision" + (groups.size === 1 ? "" : "s") + " before completion"
      : paused.length
        ? "Paused by owner"
        : recovering.length
          ? "Waiting for provider"
          : "Waiting for capacity or access";
    if (dated) details.push("Deadline at risk while blocked.");
  } else if (active.length) {
    const size = Math.min(...rows.map((r) => r.times.length));
    // More slots than open parts change nothing.
    const slots = Math.max(1, Math.min(64, active.length, capacity));
    if (size < 3)
      details.push(
        "Timing needs at least three comparable completed runs per remaining assignment. Active runs use samples longer than elapsed time.",
      );
    else {
      const scenarios = Array.from({ length: 10 }, (_, i) =>
        simulate(rows, slots, (i + 0.5) / 10, now),
      );
      const typical = scenarios[4],
        slow = scenarios[8];
      if (typical && slow) {
        summary =
          "About " +
          mins(typical.ms) +
          (mins(typical.ms) === mins(slow.ms) ? "" : "–" + mins(slow.ms)) +
          " min left";
        details.push(
          (size >= 10 ? "Moderate" : "Low") +
            " confidence · " +
            size +
            "+ comparable project samples · " +
            slots +
            " execution slots. Typical to slower runs, excluding future interruptions.",
        );
        if (dated)
          details.push(
            scenarios.filter((s) => s?.late).length +
              " of 10 historical timing scenarios miss a deadline.",
          );
      }
    }
  }
  return { summary, details };
}
