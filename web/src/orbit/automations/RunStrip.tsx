import { useVoiceActions } from "../voice/voiceActions";
import { Link } from "@tanstack/react-router";
import type { RunResult } from "../api";
import { Mono, StatusDot, LoadState } from "../ui";
import { RESULT_WORD, formatDuration, formatRunTime } from "./format";

/** One line of the history. `durationMs` is null when the source does not know it. */
export interface RunRow {
  readonly id: string;
  readonly startedAt: string;
  readonly result: RunResult | "active";
  readonly cancelledSteps?:readonly number[];
  readonly taskId?: string;
  readonly error?: string | null;
  readonly durationMs: number | null;
}

export const RUN_ROWS = 5;

export interface RunStripProps {
  readonly rows: ReadonlyArray<RunRow>;
  readonly loading?: boolean;
  readonly timeline?: import("react").ReactNode;
}

/** The last five runs, newest first, along the bottom of the canvas. */
export function RunStrip({ rows, timeline, loading = false }: RunStripProps) {
  const shown = rows.slice(0, RUN_ROWS);
  const status=(row:RunRow)=>row.result==="active"?"In progress":row.result==="skipped"&&row.cancelledSteps?.length?"Cancelled":row.error&&row.result==="skipped"?"Missed":RESULT_WORD[row.result];
  const cancellation=(row:RunRow)=>row.cancelledSteps?.length?"Cancelled steps "+row.cancelledSteps.join(", "):"";
  useVoiceActions([{ phrases: ["read automation history", "read recent runs"], run: () => loading ? "Loading history." :
    shown.map(row => [formatRunTime(row.startedAt),status(row),cancellation(row),row.error].filter(Boolean).join(". ")).join(". ") || "No runs yet." }]);
  return (
    <section
      aria-label="Run history"
      className="flex min-h-11 shrink-0 items-center gap-4 border-t border-[var(--orbit-border)] px-4 py-2"
    >
      <h3 className="shrink-0 text-[length:var(--orbit-text-caption)] font-medium uppercase tracking-wide text-[var(--orbit-fg-2)]">
        Runs
      </h3>
      {timeline}
      {loading ? (
        <LoadState>Loading runs…</LoadState>
      ) : shown.length === 0 ? (
        <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">No runs yet.</p>
      ) : (
        <ul className="flex flex-wrap items-center gap-x-5 gap-y-1">
          {shown.map((row) => (
            <li key={row.id} className="flex min-w-0 flex-wrap items-center gap-2.5 text-[length:var(--orbit-text-body)]">
              <Mono>{formatRunTime(row.startedAt)}</Mono>
              <StatusDot tone={row.result === "active" ? "live" : row.result === "ok" ? "success" : row.result === "failed" ? "danger" : row.error && row.result === "skipped" ? "warn" : "idle"} label={status(row)} />
              {!!row.cancelledSteps?.length&&row.result!=="active"&&<span className="text-xs text-muted-foreground">{cancellation(row)}</span>}
              {row.error && <span className="max-w-64 text-xs text-muted-foreground">{row.error}</span>}
              {row.taskId && (
                <Link to="/orbit/work" search={{ tab: "board" }} hash={row.taskId}
                  className="text-xs underline underline-offset-4">View task</Link>
              )}
              {row.durationMs === null ? null : <Mono className="text-[var(--orbit-fg-2)]">{formatDuration(row.durationMs)}</Mono>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
