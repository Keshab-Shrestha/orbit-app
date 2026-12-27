import { useState } from "react";
import type { TaskRun } from "@orbit/contracts";
import { Link } from "@tanstack/react-router";
import { formatDate, formatTime } from "./time";

export function SkillUsage({
  runs,
  unavailable,
}: {
  readonly runs: readonly TaskRun[];
  readonly unavailable?: boolean | undefined;
}) {
  const latest = runs[0];
  const [visible, show] = useState(false);
  const [limit, more] = useState(20);
  return (
    <section
      aria-label="Skill usage"
      className="space-y-1.5 rounded-(--surface-radius) border border-border bg-card px-4 py-3 text-xs text-muted-foreground"
    >
      <p>
        <span className="font-medium text-foreground">Last used</span>{" "}
        {latest ? (
          <time dateTime={latest.startedAt}>{formatDate(latest.startedAt)}</time>
        ) : unavailable ? (
          "History unavailable"
        ) : (
          "No recorded runs"
        )}
      </p>
      {latest && (
        <details onToggle={(e) => show(e.currentTarget.open)}>
          <summary className="cursor-pointer text-foreground">
            {runs.length} {runs.length === 1 ? "run" : "runs"}
          </summary>
          {visible && (
            <ul className="mt-2 space-y-1.5">
              {runs.slice(0, limit).map((run) => (
                <li key={run.id} className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <Link
                    to="/orbit/work"
                    search={{ tab: "board", run: run.id }}
                    hash={run.taskId}
                    className="min-w-0 break-words font-medium text-foreground underline underline-offset-2"
                  >
                    {run.skillContext?.title || "Open run"}
                  </Link>
                  <time dateTime={run.startedAt}>
                    {formatDate(run.startedAt)} · {formatTime(run.startedAt)}
                  </time>
                </li>
              ))}
            </ul>
          )}
          {visible && runs.length > limit && (
            <button type="button" className="underline" onClick={() => more((n) => n + 20)}>
              Show more runs · {runs.length - limit} remaining
            </button>
          )}
        </details>
      )}
    </section>
  );
}
