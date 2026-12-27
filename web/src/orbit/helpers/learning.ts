import type { Improvement, MemoryFact, Routine, Task } from "../api";
import { isWeeklyReview } from "../workflows/weeklyReview";

const week = 7 * 86_400_000;

function summarize(tasks: readonly Task[], end: number) {
  let done = 0;
  let failed = 0;
  let rated = 0;
  let stars = 0;
  for (const task of tasks) {
    const at = Date.parse(task.updatedAt);
    if (!(at > end - week && at <= end)) continue;
    if (task.state === "done") done++;
    else if (task.state === "failed") failed++;
    else continue;
    if (task.rating !== null) {
      rated++;
      stars += task.rating;
    }
  }
  const total = done + failed;
  return {
    done, failed, total, rated,
    success: total ? (100 * done) / total : null,
    rating: rated ? stars / rated : null,
  };
}

export function performanceTrend(tasks: readonly Task[], now: number) {
  const current = summarize(tasks, now);
  const previous = summarize(tasks, now - week);
  const change = current.success === null || previous.success === null
    ? null : Math.round(current.success - previous.success);
  return { current, previous, change };
}

export interface LearningEntry {
  key: string;
  at: number;
  category: "Reviews" | "Decisions" | "Memory";
  title: string;
  detail: string;
  taskId?: string;
  improvement?: Improvement;
}

export function learningHistory(
  tasks: readonly Task[],
  routines: readonly Routine[],
  items: readonly Improvement[],
  memories: readonly MemoryFact[],
): LearningEntry[] {
  const entries: LearningEntry[] = [];
  const reviews = new Set(routines.filter(isWeeklyReview).map((r) => "wf:" + r.id));
  for (const task of tasks) {
    if (!task.labels.some((l) => reviews.has(l) || l.startsWith("review-slot:"))) continue;
    const slot = Number(task.labels.find((l) => l.startsWith("review-slot:"))?.slice(12));
    const started = Date.parse(task.createdAt);
    const late = Number.isFinite(slot) && started - slot > 300_000;
    entries.push({
      key: "review-" + task.id, at: started, category: "Reviews",
      title: late ? "Recovered weekly review" : "Weekly improvement review",
      detail: task.state === "needs-you" ? "Waiting for your review" : task.state,
      taskId: task.id,
    });
  }
  for (const item of items) {
    if (item.state === "proposed") continue;
    entries.push({
      key: "decision-" + item.id, at: item.decidedAt ?? item.createdAt, category: "Decisions",
      title: (item.targetName ?? item.target) + " · " + (item.kind === "soul" ? "Instructions" : "Skill") + " " + item.state,
      detail: item.why, improvement: item,
    });
  }
  for (const memory of memories) {
    entries.push({
      key: "memory-" + memory.id, at: Date.parse(memory.createdAt), category: "Memory",
      title: "Saved " + memory.kind + (memory.source ? " · " + memory.source : ""),
      detail: memory.text,
    });
  }
  return entries.sort((a, b) => b.at - a.at);
}
