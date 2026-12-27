import { GoalPortion, type PersonalHint } from "@orbit/contracts";
import type { LearningSample } from "@orbit/shared/agentPerformance";
import { decisionFor, recoveryGroup } from "@orbit/shared/goalProgress";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { eligibleGoals, sensitive } from "../rag/continuity.ts";
import { priorities } from "../goals/Planning.ts";
import { clean, day, hint, digest } from "./Signals.ts";

export type Plan = {
  project: string;
  id: string;
  title: string;
  thread: string;
  starter: string;
  updated: string;
  parts: readonly GoalPortion[];
};
const decode = Schema.decodeEffect(Schema.fromJsonString(Schema.Array(GoalPortion)));
export const readPlans = Effect.fn("assistance.plans")(function* (
  db: SqlClient.SqlClient,
  project: string,
  thread = "",
) {
  const rows = yield* eligibleGoals(db, project, thread, !!thread);
  const plans: Plan[] = [];
  for (const row of rows) {
    if (!row.starter || !clean(row.title)) continue;
    const parts = yield* decode(row.portions).pipe(Effect.orElseSucceed(() => []));
    if (
      !parts.length ||
      parts.some((p) => !p.approved || sensitive(p.title + "\n" + p.instructions))
    )
      continue;
    plans.push({
      project,
      id: row.id,
      title: clean(row.title),
      thread: row.manager,
      starter: row.starter,
      updated: row.updated,
      parts,
    });
  }
  return plans;
});

function subject(s: string) {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
export function planHints(plans: Plan[], now: number, related: boolean, capacity: number) {
  const items: PersonalHint[] = [];
  const work = new Map<string, Plan>();
  const collisions = new Set<string>();
  const open = plans.filter((plan) =>
    plan.parts.some((p) => p.dispatchState !== "completed" && !p.execution?.paused),
  );
  for (const plan of open) {
    const { project, id, title, thread, starter, parts } = plan;
    const left = priorities(parts).filter(
      (r) => r.p.dispatchState !== "completed" && !r.p.execution?.paused,
    );
    const review = left.filter((r) => r.p.dispatchState === "needs_attention");
    const running = left.filter((r) => r.p.dispatchState === "running");
    const waiting = left.filter((r) => r.p.queueReason);
    const ready = left
      .filter(
        (r) =>
          r.p.dispatchState !== "running" &&
          r.p.dispatchState !== "needs_attention" &&
          !r.p.queueReason &&
          (r.p.dependsOn ?? []).every((d) => parts[d]?.dispatchState === "completed"),
      )
      .sort((a, b) => a.deadline - b.deadline || b.unlock - a.unlock);
    const deadline = Math.min(...left.map((r) => r.deadline));
    const urgent = deadline < now + day;
    const limited = waiting.some(
      ({ p }) =>
        p.dispatchError?.startsWith("Provider limit reached.") ||
        p.dispatchError?.startsWith("Waiting for the original provider"),
    );
    const done = parts.filter((p) => p.dispatchState === "completed").length;
    const steps: string[] = [];
    const handled = new Set<string>();
    for (const { p, i } of review) {
      const shared = recoveryGroup(p);
      if (shared && handled.has(shared)) continue;
      if (shared) handled.add(shared);
      const count = shared ? review.filter((row) => recoveryGroup(row.p) === shared).length : 1;
      steps.push(
        (count > 1 ? count + " assignments" : "#" + (i + 1)) +
          " · " +
          (shared ?? decisionFor(p.dispatchError ?? "")),
      );
    }
    if (limited)
      steps.push(
        "Provider capacity is limited. Orbit will recheck automatically. Review the routing policy if the deadline cannot wait.",
      );
    if (urgent && waiting.length)
      steps.push("Consider delaying lower-priority work to free capacity for this deadline.");
    if (ready[0])
      steps.push(
        "#" +
          (ready[0].i + 1) +
          " is ready" +
          (ready[0].unlock ? " and unlocks " + ready[0].unlock + " dependent assignments" : "") +
          ". Check progress before intervening.",
      );
    if (waiting.length)
      steps.push(
        waiting.length + " queued for resources or access. Orbit will recheck before starting.",
      );
    if (running.length)
      steps.push(running.length + " running. Let them finish before starting overlapping work.");
    if (!steps.length) steps.push("Check prerequisites and stopped assignments before continuing.");
    const status = review.length
      ? "Review"
      : urgent
        ? "Deadline approaching"
        : limited
          ? "Waiting for provider"
          : running.length
            ? "In progress"
            : waiting.length
              ? "Queued"
              : "Next";
    const stage =
      review.length || urgent ? "Now" : running.length || waiting.length ? "Watching" : "Next";
    const why =
      done +
      " of " +
      parts.length +
      " returned. " +
      (urgent
        ? deadline < now
          ? "The recorded deadline has passed. "
          : "A deadline falls within 24 hours. "
        : "") +
      steps[0];
    items.push({
      ...hint(
        "Plan",
        project,
        { kind: "thread", id: thread },
        status + " · " + title,
        why,
        urgent ? 98 : review.length ? 89 : ready.length ? 78 : 52,
        id + "|" + stage + "|" + done + "|" + review.length,
      ),
      stage,
      planKey: digest(["goal", project, id]),
      decision: review.length > 0,
      updated: Date.parse(plan.updated),
      progress: { done, total: parts.length },
      steps,
      relatedThreads: [starter],
      tasks: [id, ...parts.flatMap((p) => (p.startedTaskId ? [p.startedTaskId] : []))],
    });
    if (!related) continue;
    for (const { p } of left) {
      const key = subject(p.title);
      if (key.length < 14) continue;
      const other = work.get(key);
      if (!other) {
        work.set(key, plan);
        continue;
      }
      if (other.project === project || collisions.has(key)) continue;
      collisions.add(key);
      items.push({
        ...hint(
          "Related work",
          project,
          { kind: "thread", id: thread },
          "Check for duplicated work",
          "Two opted-in projects have matching open assignment titles. Compare their scope before combining any work.",
          82,
          other.id + "|" + id + "|" + key,
        ),
        stage: "Opportunity",
        relatedThreads: [starter, other.thread, other.starter],
        steps: [
          "Check the scope in " + title + ".",
          "Compare with " + other.title + ". Keep approvals and files in their original projects.",
        ],
      });
    }
  }
  if (related && capacity >= 0) {
    const busy = open.filter((p) =>
      p.parts.some((x) => x.dispatchState === "running" || x.dispatchState === "queued"),
    );
    const count = busy
      .flatMap((p) => p.parts)
      .filter((p) => p.dispatchState === "running" || p.dispatchState === "queued").length;
    if (new Set(busy.map((p) => p.project)).size > 1 && count > capacity)
      items.push({
        ...hint(
          "Resources",
          null,
          { kind: "resources" },
          "Projects competing for capacity",
          count +
            " approved assignments are running or queued for " +
            capacity +
            " Mac slots. Stagger new batches.",
          79,
          busy
            .map((p) => p.id)
            .sort()
            .join("|"),
        ),
        stage: "Watching",
        relatedThreads: busy.flatMap((p) => [p.starter, p.thread]),
      });
  }
  return items;
}

export function anticipate(rows: readonly LearningSample[], now: number, enabled: Set<string>) {
  const groups = new Map<string, LearningSample[]>();
  for (const r of rows) {
    if (
      !enabled.has(r.project) ||
      r.started < now - 28 * day ||
      r.started > now ||
      !r.recipe ||
      r.category === "other"
    )
      continue;
    const key = JSON.stringify([r.project, r.category, r.recipe, r.agent]);
    const group = groups.get(key) ?? [];
    group.push(r);
    groups.set(key, group);
  }
  const items: PersonalHint[] = [];
  for (const [key, group] of groups) {
    const samples = group.sort((a, b) => b.started - a.started);
    const latest = samples[0]!;

    const independent = new Map<string, LearningSample>();
    for (const sample of samples)
      if (!independent.has(sample.root)) independent.set(sample.root, sample);
    const evidence = [...independent.values()].slice(0, 4);
    if (
      evidence.some(
        (r) => !r.approved || !r.verified || !r.first || r.issue || r.failed || r.intervention,
      )
    )
      continue;
    const times = evidence.map((r) => r.started);
    if (times.length < 4) continue;
    const gaps = times
      .slice(1)
      .map((t, i) => times[i]! - t)
      .sort((a, b) => a - b);
    const period = gaps[1]!;
    if (period < day * 0.8 || gaps[2]! - gaps[0]! > period * 0.25) continue;
    const next = latest.started + period;
    if (next < now - day * 0.5 || next > now + day * 0.5) continue;
    items.push({
      ...hint(
        "Routine",
        latest.project,
        { kind: "task", id: latest.task },
        "Prepare a recurring " + latest.category + " task",
        "Four independent, verified runs followed a similar interval. Check the previous result and confirm the inputs before repeating it.",
        67,
        key + "|" + latest.task,
      ),
      stage: "Opportunity",
      steps: [
        "Review the last verified output.",
        "Check for changed inputs or overlapping work.",
        "Confirm a new run only if still needed.",
      ],
    });
  }
  return items;
}
