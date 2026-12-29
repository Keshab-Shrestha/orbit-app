import { useVoiceActions } from "../voice/voiceActions";
import type { RunResult } from "../api";
import { RESULT_WORD, formatRunTime } from "./format";
import { FlowRuns } from "../../sky/FlowRuns";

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

const RUN_ROWS = 5;

export interface RunStripProps {
  readonly rows: ReadonlyArray<RunRow>;
  readonly loading?: boolean;
  readonly timeline?: import("react").ReactNode;
}

/** The runs in the footer of the canvas. Voice reads the last five. */
export function RunStrip({ rows, timeline, loading = false }: RunStripProps) {
  const status=(row:RunRow)=>row.result==="active"?"In progress":row.result==="skipped"&&row.cancelledSteps?.length?"Cancelled":row.error&&row.result==="skipped"?"Missed":RESULT_WORD[row.result];
  const cancellation=(row:RunRow)=>row.cancelledSteps?.length?"Cancelled steps "+row.cancelledSteps.join(", "):"";
  useVoiceActions([{ phrases: ["read automation history", "read recent runs"], run: () => loading ? "Loading history." :
    rows.slice(0, RUN_ROWS).map(row => [formatRunTime(row.startedAt),status(row),cancellation(row),row.error].filter(Boolean).join(". ")).join(". ") || "No runs yet." }]);
  return <FlowRuns rows={rows} loading={loading} timeline={timeline} status={status} note={cancellation} />;
}
