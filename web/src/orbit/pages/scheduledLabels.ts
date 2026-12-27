import type { ScheduledTask } from "@orbit/contracts";

/** Short words for the last-run status of a schedule (ADR-099). */
export const STATUS_WORD: Record<ScheduledTask["lastRunStatus"], string> = {
  never: "Not run yet",
  running: "Running now",
  succeeded: "Last run done",
  failed: "Last run failed",
};

/** The "Created by" chip text. An actor kind that Orbit does not know (or "system") shows nothing. */
export function createdByLabel(createdBy: unknown): string | null {
  if (createdBy === "user") return "Created by You";
  if (createdBy === "agent") return "Created by an agent";
  return null;
}
