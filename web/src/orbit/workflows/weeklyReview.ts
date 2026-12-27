import type { Routine, Task } from "../api";
import { nextRun, parseSchedule } from "../automations/schedule";

export function isWeeklyReview(routine: Routine) {
  if (routine.name.trim().toLowerCase() !== "weekly improvement review") return false;
  const schedule = parseSchedule(routine.schedule);
  return schedule.advanced === null && schedule.freq === "weekly" && schedule.days.length === 1;
}

export function dueReviewSlot(routine: Routine, tasks: readonly Task[], now: number) {
  if (routine.paused || !routine.agentId || !routine.updatedAt || !isWeeklyReview(routine)) {
    return null;
  }
  const updated = Date.parse(routine.updatedAt);
  if (!Number.isFinite(updated)) return null;
  const schedule = parseSchedule(routine.schedule);
  const start = Math.max(updated, now - 8 * 86_400_000);
  let slot = nextRun(schedule, new Date(start))?.getTime();
  if (slot === undefined || slot > now) return null;
  const following = nextRun(schedule, new Date(slot))?.getTime();
  if (following !== undefined && following <= now) slot = following;
  if (routine.lastRunAt && Date.parse(routine.lastRunAt) >= slot) return null;
  const label = "wf:" + routine.id;
  for (const task of tasks) {
    if (!task.labels.includes(label)) continue;
    if (Date.parse(task.createdAt) >= slot || task.labels.includes("review-slot:" + slot)) return null;
    if (task.state === "queued" || task.state === "running" || task.state === "held") return null;
  }
  return slot;
}
