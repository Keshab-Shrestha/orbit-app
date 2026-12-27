import type { RunResult, WorkflowTrigger } from "../api";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Nov 12, 8:00". Local time unless `utc` is true (tests use it). */
export function formatRunTime(iso: string | null, utc = false): string {
  if (iso === null) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Unknown";
  const month = utc ? d.getUTCMonth() : d.getMonth();
  const day = utc ? d.getUTCDate() : d.getDate();
  const hour = utc ? d.getUTCHours() : d.getHours();
  const minute = utc ? d.getUTCMinutes() : d.getMinutes();
  return `${MONTHS[month]} ${day}, ${hour}:${String(minute).padStart(2, "0")}`;
}

/** "0.9 s", "12 s", "1 min 12 s". */
export function formatDuration(ms: number): string {
  if (ms < 10_000) return `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const rest = seconds % 60;
  return rest === 0 ? `${Math.floor(seconds / 60)} min` : `${Math.floor(seconds / 60)} min ${rest} s`;
}

export interface TriggerWords {
  /** The sentence in words. */
  readonly text: string;
  /** An identifier that follows the text, shown in mono. */
  readonly mono: string | null;
}

export function triggerWords(trigger: WorkflowTrigger): TriggerWords {
  switch (trigger.kind) {
    case "manual":
      return { text: "By hand", mono: null };
    case "schedule":
      return { text: trigger.every.trim() === "" ? "On a timer" : trigger.every, mono: null };
    case "event":
      return { text: "When", mono: trigger.name };
  }
}

export const RESULT_WORD: Record<RunResult, string> = { ok: "Done", failed: "Failed", skipped: "Skipped" };
