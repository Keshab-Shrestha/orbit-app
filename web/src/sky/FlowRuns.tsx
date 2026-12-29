import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { formatDuration, formatRunTime } from "../orbit/automations/format";
import type { RunRow } from "../orbit/automations/RunStrip";
import { LoadState } from "../orbit/ui";

const SHOWN = 24;

/** The runs of one workflow as marks on a line, the newest at the right. */
export function FlowRuns({ rows, loading, timeline, status, note }: {
  readonly rows: ReadonlyArray<RunRow>;
  readonly loading: boolean;
  readonly timeline: ReactNode;
  readonly status: (row: RunRow) => string;
  readonly note: (row: RunRow) => string;
}) {
  const latest = rows[0];
  const text = (row: RunRow) =>
    [formatRunTime(row.startedAt), status(row), row.durationMs === null ? "" : formatDuration(row.durationMs), note(row), row.error].filter(Boolean).join(" · ");
  return (
    <section aria-label="Run history" className="flow-runs">
      <h3>Runs</h3>
      {loading ? <LoadState>Loading runs…</LoadState> : !latest ? <p>No runs yet. Press Run to make the first one.</p> : (
        <>
          <ol>
            {rows.slice(0, SHOWN).toReversed().map((row) => (
              <li key={row.id} data-result={row.result}>
                {row.taskId
                  ? <Link to="/orbit/work" search={{ tab: "board" }} hash={row.taskId} aria-label={"View task. " + text(row)} />
                  : <span tabIndex={0} role="img" aria-label={text(row)} />}
                <small aria-hidden>{text(row)}</small>
              </li>
            ))}
          </ol>
          <p data-result={latest.result}><b>{status(latest)}</b> {formatRunTime(latest.startedAt)}{latest.error ? " · " + latest.error : ""}</p>
        </>
      )}
      <span className="flow-grow" />
      {timeline}
    </section>
  );
}
