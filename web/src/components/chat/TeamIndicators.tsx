import { SupervisedProject } from "../../orbit/helpers/SupervisedProject";
import { GoalEvidence } from "../../orbit/helpers/GoalEvidence";
import { TeamForecast } from "./TeamForecast";
import { macDesktop } from "../../lib/macDefaults";
import { visibleGoalProgress } from "@orbit/shared/goalProgress";
import type { Goal } from "@orbit/contracts";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@orbit/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@orbit/contracts";
import * as Atom from "effect/reactivity/Atom";
import { Activity, ChartNoAxesColumn, UsersRound } from "lucide-react";
import { tickTextContent } from "../../lib/tickTextContent";
import type { TeamAssignment } from "../../orbit/helpers/teamActivity";
import { phase, phases, type Phase } from "../../orbit/helpers/teamFlow";
import { teamMetrics } from "../../orbit/helpers/teamMetrics";
import { formatAgo } from "../../orbit/overview/format";
import { environmentThreadDetails } from "../../state/threads";
import "./teamFlow.css";

const activityItems = Atom.family((environmentId: EnvironmentId) =>
  Atom.family((key: string) => {
    const ids = JSON.parse(key) as ThreadId[];
    return Atom.make(
      (get) =>
        new Map(
          ids.map((id) => [
            id,
            get(environmentThreadDetails.visibleTurnItemsAtom(scopeThreadRef(environmentId, id))),
          ]),
        ),
    );
  }),
);

function RunSummary({
  goal,
  progress,
  rows,
  environmentId,
  managerId,
  working,
}: {
  goal?: Goal | null | undefined;
  rows: readonly TeamAssignment[];
  environmentId: EnvironmentId;
  managerId?: ThreadId | undefined;
  working: boolean;
  progress: ReturnType<typeof visibleGoalProgress>;
}) {
  const ids = new Set(
    rows.flatMap((r) => (r.threadId && r.runtimeId && !r.remote ? [r.threadId] : [])),
  );
  if (managerId && rows.some((row) => row.originThread === managerId && row.batchId))
    ids.add(managerId);
  const items = useAtomValue(activityItems(environmentId)(JSON.stringify([...ids].sort())));
  const {
    measure: reported,
    report,
    finished,
    failed,
    operation,
    updated,
    tracked,
  } = teamMetrics(rows, items, managerId);
  const latest = Math.max(updated, Date.parse(goal?.updatedAt ?? "") || 0);
  const stamp = latest ? new Date(latest).toISOString() : null;
  const disagreement =
    reported &&
    progress &&
    ((/^files?$/.test(reported.unit) &&
      progress.outputs.total > 0 &&
      (reported.total !== progress.outputs.total || reported.done !== progress.outputs.verified)) ||
      (/^tasks?$/.test(reported.unit) &&
        (reported.total !== progress.total || reported.done !== progress.returned)));
  const incomplete =
    !progress && !!goal?.portions.some((p) => p.assignmentId && rows.some((r) => r.id === p.assignmentId));
  const measure = progress?.outputs.total
    ? { done: progress.outputs.verified, total: progress.outputs.total, unit: "outputs verified" }
    : progress
      ? { done: progress.verified, total: progress.total, unit: "verified" }
      : incomplete
        ? undefined
        : reported;
  const label = measure && [measure.done, "of", measure.total, measure.unit].join(" ");
  return (
    <>
      <section className="team-overall" aria-label="Overall progress">
        <div className="metric-heading">
          <ChartNoAxesColumn aria-hidden />
          Overall progress
          <span>
            {!progress && label ? "Reported · " : ""}
            {label || (incomplete ? "Partial team view" : "No total reported")}
          </span>
        </div>
        {measure && (
          <div
            className="team-meter"
            role="progressbar"
            aria-label={progress ? "Verified progress" : "Reported progress"}
            aria-valuetext={label}
            aria-valuenow={measure.done}
            aria-valuemax={measure.total}
          >
            <span style={{ width: (100 * measure.done) / measure.total + "%" }} />
          </div>
        )}
        {!!progress?.outputs.total && (
          <>
            <div className="execution-line">
              <span>
                {progress.outputs.changed} of {progress.outputs.total} outputs changed
              </span>
              {progress.requirements > 0 && (
                <span>
                  {progress.satisfied} of {progress.requirements} criteria reviewed
                </span>
              )}
            </div>
            <div
              className="team-meter"
              role="progressbar"
              aria-label="Outputs changed"
              aria-valuenow={progress.outputs.changed}
              aria-valuemax={progress.outputs.total}
            >
              <span
                style={{ width: (100 * progress.outputs.changed) / progress.outputs.total + "%" }}
              />
            </div>
          </>
        )}
        {progress &&
          progress.returned === progress.total &&
          goal?.portions.some((p) => p.execution?.audit) && (
            <div className="execution-line">
              <span>{progress.audit}</span>
            </div>
          )}
        {macDesktop &&
          progress &&
          goal?.status === "approved" &&
          progress.returned < progress.total && (
            <TeamForecast
              key={JSON.stringify([environmentId, goal.goalTaskId])}
              goal={goal}
              environmentId={environmentId}
            />
          )}
        {goal?.portions[0]?.supervision && (progress || goal.status==="proposed") && <SupervisedProject goal={goal} environmentId={environmentId}/>}
        {progress && goal && <GoalEvidence goal={goal} progress={progress} environmentId={environmentId} compact />}
        {disagreement && reported && (
          <p className="text-muted-foreground">
            Agent reported {reported.done}/{reported.total} {reported.unit}. The meter uses saved
            checks.
          </p>
        )}
        {progress && (
          <details className="team-report">
            <summary>
              {progress.returned} returned ·{" "}
              {progress.actions === progress.decisions
                ? progress.decisions + " need a decision"
                : progress.actions + " grouped decisions"}
              {progress.recovering ? " · " + progress.recovering + " recovering" : ""}
            </summary>
            <p className="whitespace-pre-wrap break-words">{progress.report}</p>
            {reported && (
              <p>
                Agent report · {reported.done} of {reported.total} {reported.unit}
              </p>
            )}
            {!reported && report && <p>{report}</p>}
          </details>
        )}
        {!incomplete && !measure && report && (
          <details className="team-report">
            <summary>Latest report</summary>
            <p>{report}</p>
          </details>
        )}
      </section>
      <section className="team-execution" aria-label="Live execution">
        <div className="metric-heading">
          <Activity aria-hidden />
          Live execution
          {stamp && (
            <time
              dateTime={stamp}
              title={new Date(updated).toLocaleString()}
              ref={tickTextContent((now) => "Updated " + formatAgo(stamp, new Date(now)), true)}
            />
          )}
        </div>
        <div className="execution-line" data-running={working}>
          {working ? operation || "Working" : "Idle"}
          {working && stamp && (
            <small
              ref={tickTextContent(
                (now) =>
                  now - latest >= 120000
                    ? "No new activity for " + Math.floor((now - latest) / 60000) + " min"
                    : "",
                true,
              )}
            />
          )}
          <span>
            {tracked ? (
              <>
                {finished} {finished === 1 ? "action" : "actions"} completed
                {failed > 0 && " · " + failed + " failed"}
              </>
            ) : (
              "No actions reported"
            )}
          </span>
        </div>
      </section>
    </>
  );
}

export function TeamIndicators({
  goal,
  rows,
  managerId,
  environmentId,
  earlier,
  board,
  filter,
  setFilter,
}: {
  goal?: Goal | null | undefined;
  rows: readonly TeamAssignment[];
  managerId?: ThreadId | undefined;
  environmentId: EnvironmentId;
  earlier: boolean;
  board?: boolean;
  filter: Phase | null;
  setFilter: (filter: Phase | null) => void;
}) {
  const counts = phases
    .map((key) => ({ key, n: rows.filter((r) => phase(r) === key).length }))
    .filter((s) => s.n);
  const progress = earlier ? null : visibleGoalProgress(goal, rows);
  const saved = macDesktop ? progress : null;
  const done = saved?.returned ?? counts.find((s) => s.key === "Done")?.n ?? 0;
  const total = saved?.total ?? rows.length;
  return (
    <div className="team-indicators">
      <span className="sr-only" role="status" aria-atomic="true">
        {earlier ? "Earlier assignments" : "Team activity"} ·{" "}
        {counts.map((c) => c.n + " " + c.key.toLowerCase()).join(", ")}
      </span>
      {!earlier && (
        <RunSummary
          goal={goal}
          progress={progress}
          rows={rows}
          environmentId={environmentId}
          managerId={managerId}
          working={counts.some((s) => s.key === "Working")}
        />
      )}
      <section className="team-counts" aria-label="Team activity">
        <div className="metric-heading">
          <UsersRound aria-hidden />
          {earlier ? "Earlier assignments" : "Team activity"}
          <span>
            {done} of {total} {saved ? "returned" : "done"}
          </span>
        </div>
        <div
          className="team-meter"
          role="progressbar"
          aria-label="Completed assignments"
          aria-valuenow={done}
          aria-valuemin={0}
          aria-valuemax={total}
        >
          <span style={{ width: (100 * done) / Math.max(1, total) + "%" }} />
        </div>
        <div
          className="phase-filter"
          role="group"
          aria-label={board ? "Highlight agents" : "Filter assignments"}
        >
          {!board && (
            <button type="button" aria-pressed={!filter} onClick={() => setFilter(null)}>
              All {rows.length}
            </button>
          )}
          {counts.map(({ key, n }) => (
            <button
              key={key}
              type="button"
              data-phase={key}
              aria-pressed={filter === key}
              onClick={() => setFilter(filter === key ? null : key)}
            >
              {key} {n}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
