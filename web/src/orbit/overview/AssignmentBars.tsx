import type { Goal } from "@orbit/contracts";
import { useEffect, useMemo, useState } from "react";
import type { TeamAssignment } from "../helpers/teamActivity";
import { phase, phaseLabel } from "../helpers/teamFlow";
import { span } from "../automations/OperationProgress";
import { isRecovering } from "../inbox/decisions";

export function useClock() {
  const [now, set] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) set(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}
export function assignmentTimes(row: TeamAssignment, goal?: Goal | null) {
  const p = goal?.portions.find((p, i) => (p.assignmentId ?? String(i)) === row.id);
  const start = Date.parse(row.startedAt ?? p?.execution?.started ?? "");
  const finish = Date.parse(p?.execution?.finished ?? "");
  const update = Date.parse(row.updatedAt ?? "");
  const last = Math.max(
    ...[start, finish, update, Date.parse(p?.execution?.lastActivity ?? "")].filter(
      Number.isFinite,
    ),
  );
  const state =
    row.status === "Thread not loaded"
      ? "Unavailable"
      : row.status === "Failed" ||
          (row.decision === "recovery" && p?.execution?.evidence === "failed")
        ? "Failed"
        : row.status === "Stopped"
          ? "Stopped"
          : row.status.startsWith("Waiting")
            ? "Waiting"
            : row.decision === "approval" || row.approval
              ? "Approval"
              : row.decision === "answer"
                ? "Question"
                : p && isRecovering(p)
                  ? "Recovering"
                  : row.decision === "recovery"
                    ? "Review"
                    : phase(row);
  return { p, start, finish, last, state };
}
export function AssignmentBars({
  rows,
  goal,
  select,
  selected,
}: {
  rows: readonly TeamAssignment[];
  goal?: Goal | null | undefined;
  select: (id: string) => void;
  selected?: string | undefined;
}) {
  const now = useClock();
  const entries = useMemo(
    () => rows.map((row) => ({ row, ...assignmentTimes(row, goal) })),
    [rows, goal],
  );
  const start = Math.min(...entries.map((e) => e.start).filter(Number.isFinite));
  const end = Math.max(...entries.map((e) => (e.row.active ? Math.max(now, e.last) : e.last)));
  const range = Math.max(1000, end - start);
  if (!entries.length) return null;
  return (
    <div className="bt-bars">
      {Number.isFinite(start) && (
        <div className="flex justify-between text-xs text-muted-foreground">
          <span>{new Date(start).toLocaleString()}</span>
          <span>{span(Math.max(0, end - start))}</span>
        </div>
      )}
      {entries.map(({ row, start: at, last, finish, state }) => {
        const stop = row.active ? now : Number.isFinite(finish) ? finish : last;
        const timed = Number.isFinite(at) && stop >= at;
        const label = ["Working", "Recovering", "Unavailable", "Failed"].includes(state)
          ? state
          : phaseLabel(row);
        return (
          <button
            type="button"
            key={row.id}
            aria-pressed={selected === row.id}
            className="bt-segment"
            data-state={state}
            onClick={() => select(row.id)}
            title={[row.name, row.title, label, row.queueNote, timed && span(stop - at)]
              .filter(Boolean)
              .join(" · ")}
          >
            <span className="truncate font-medium">{row.name}</span>
            <span className="bt-track">
              {timed && (
                <i
                  style={{
                    left: Math.min(99, (100 * (at - start)) / range) + "%",
                    width: (100 * (stop - at)) / range + "%",
                  }}
                />
              )}
            </span>
            <span className="truncate text-right">{label}</span>
          </button>
        );
      })}
    </div>
  );
}
