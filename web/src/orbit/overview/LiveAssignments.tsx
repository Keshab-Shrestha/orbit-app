import { AuthOrchestrationOperateScope, type Goal, type EnvironmentId } from "@orbit/contracts";
import { goalProgress } from "@orbit/shared/goalProgress";
import { threadKey } from "@orbit/client-runtime/state/entities";
import { Link } from "@tanstack/react-router";
import { lazy, Suspense, useState, useEffect, useEffectEvent, useMemo } from "react";
import { RefreshCw } from "lucide-react";
import {
  useHiddenThreadKeys,
  useQuietThreadShells,
  useThreadVisibleTurnItems,
} from "../../state/entities";
import { threadFamilies } from "../../state/threads";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { teamAssignments, type TeamAssignment } from "../helpers/teamActivity";
import { GoalPanel } from "../helpers/GoalPanel";
import { useOrbitQuery, type OrbitApi } from "../api";
import { AssignmentBars, assignmentTimes, useClock } from "./AssignmentBars";
import { span, OperationLink } from "../automations/OperationProgress";
import { refreshOperations, useOperations } from "../automations/operationFeed";
import { Reply, TimelineButton } from "../automations/ExecutionTimeline";
import { TeamForecast } from "../../components/chat/TeamForecast";
import { ReassignPortion } from "../../components/chat/ReassignPortion";
import { runProgress } from "../helpers/assignmentBoard";

const OperationRun = lazy(() =>
  import("../automations/Operations").then((module) => ({ default: module.Run })),
);
const load = (api: OrbitApi) => api.tasks.list();
function Segment({
  row,
  goal,
  environment,
  operate,
}: {
  row: TeamAssignment;
  goal: Goal;
  environment: EnvironmentId;
  operate: boolean;
}) {
  const [open, show] = useState(false);
  const { p, start, last } = assignmentTimes(row, goal);
  useEffect(() => {
    if (row.threadId) return threadFamilies.mount(appAtomRegistry, environment, row.threadId);
  }, [environment, row.threadId]);
  const items = useThreadVisibleTurnItems(
    row.threadId ? { environmentId: environment, threadId: row.threadId } : null,
  );
  const tools = runProgress(row, items);
  const kinds = new Set(
    items.flatMap(({ item, visibility }) =>
      visibility === "local" &&
      row.runtimeId &&
      item.runId === row.runtimeId &&
      [
        "command_execution",
        "file_change",
        "dynamic_tool",
        "mcp_tool_call",
        "web_search",
        "file_search",
      ].includes(item.type)
        ? [item.type.replaceAll("_", " ")]
        : [],
    ),
  );
  const e = p?.execution;
  const rate = goal.portions[0]?.supervision?.limits.perMillion;
  const files = [...new Set([...(e?.files ?? []), ...(e?.pendingFiles ?? [])])];
  return (
    <section className="space-y-2 rounded-(--surface-radius) border bg-card p-3 text-xs break-words">
      <div className="bt-toolbar">
        <strong>
          {row.name} · {row.title}
        </strong>
        <span>{row.stop ?? row.status}</span>
      </div>
      <p>
        {[
          row.model || e?.model || "Model unreported",
          e?.tokens != null ? e.tokens.toLocaleString() + " tokens" : "Tokens unreported",
          rate && e?.tokens != null ? "~$" + ((rate * e.tokens) / 1e6).toFixed(3) : "",
          row.attemptCount && row.attemptCount + " attempts",
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <p className="text-muted-foreground">
        {[
          Number.isFinite(start) && "Started " + new Date(start).toLocaleString(),
          Number.isFinite(last) && "Last event " + new Date(last).toLocaleString(),
          row.verifiedBy,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {row.prerequisites?.length ? <p>Depends on {row.prerequisites.join(", ")}</p> : null}
      {(row.queueNote || p?.dispatchError || row.resolution) && (
        <p>{row.queueNote || row.resolution || p?.dispatchError}</p>
      )}
      {e?.checkpoint && <p>Checkpoint · {e.checkpoint}</p>}
      <details>
        <summary>Instructions and evidence</summary>
        <div className="max-h-64 space-y-2 overflow-auto whitespace-pre-wrap pt-2">
          <p>{p?.instructions || row.description}</p>
          <p>{p?.routingReason}</p>
          {kinds.size > 0 && (
            <p>
              {[...kinds].join(", ")} · {tools.finished} finished · {tools.failed} failed ·{" "}
              {tools.step}
            </p>
          )}
          {files.map((file) => (
            <p key={file}>{file}</p>
          ))}
          {row.history?.map((h, i) => (
            <p key={i}>{h}</p>
          ))}
          <p>{row.result || tools.report || row.reported || "No result recorded yet."}</p>
        </div>
      </details>
      {operate &&
        p &&
        goal.status === "approved" &&
        (p.dispatchState === "needs_attention" || p.dispatchState === "completed") && (
          <ReassignPortion
            key={goal.updatedAt}
            environmentId={environment}
            goal={goal}
            index={goal.portions.indexOf(p)}
          />
        )}
      {row.threadId && (
        <div className="bt-toolbar">
          <Link
            className="underline"
            to="/$environmentId/$threadId"
            params={{ environmentId: environment, threadId: row.threadId }}
          >
            Open assignment
          </Link>
          {operate && row.replySupported && (
            <button className="bt-action" type="button" onClick={() => show(!open)}>
              {open ? "Close chat" : "Inspect, stop or resume in chat"}
            </button>
          )}
        </div>
      )}
      {open && operate && row.threadId && row.replySupported && (
        <div className="flex h-[58vh] flex-col">
          <Reply
            title={row.title}
            thread={row.threadId}
            environment={environment}
            back={() => show(false)}
          />
        </div>
      )}
    </section>
  );
}
function Meter({ name, n, total }: { name: string; n: number; total: number }) {
  return (
    <div className="min-w-0 space-y-1 text-xs">
      <div className="flex flex-wrap justify-between gap-1">
        <span>{name}</span>
        <strong>
          {n}/{total}
        </strong>
      </div>
      <div
        className="bt-meter"
        role="progressbar"
        aria-label={name}
        aria-valuenow={n}
        aria-valuemax={total}
      >
        <i style={{ width: (100 * n) / total + "%" }} />
      </div>
    </div>
  );
}
function Progress({ goal, rows }: { goal: Goal; rows: TeamAssignment[] }) {
  const now = useClock();
  const record = useMemo(() => goalProgress(goal), [goal]);
  const data = useMemo(() => rows.map((row) => assignmentTimes(row, goal)), [rows, goal]);
  const count = (...states: string[]) => data.filter((d) => states.includes(d.state)).length;
  const working = data.filter(
    (d, i) => rows[i]?.active && (d.state === "Working" || d.state === "Recovering"),
  ).length;
  const last = Math.max(Date.parse(goal.updatedAt), ...data.map((d) => d.last));
  const start = Date.parse(goal.createdAt);
  const finished = record.total === record.returned || goal.status === "stopped";
  const elapsed = Math.max(0, (finished ? last : now) - start);
  const eta =
    !finished &&
    working &&
    record.returned >= 3 &&
    !count("Approval", "Question", "Unavailable", "Review", "Failed", "Stopped", "Recovering") &&
    !record.decisions &&
    !record.recovering &&
    !record.invalid &&
    now - last <= 120000 &&
    !goal.portions[0]?.supervision?.paused
      ? (elapsed * record.remaining) / record.returned
      : null;
  const stale = !finished && working > 0 && now - last > 120000;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-3 tabular-nums">
        <Meter name="Returned" n={record.returned} total={record.total} />
        <Meter name="Executing now" n={working} total={record.total} />
        <Meter name="Verified" n={record.verified} total={record.total} />
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
        {[
          "Working",
          "Recovering",
          "Waiting",
          "Approval",
          "Question",
          "Review",
          "Done",
          "Failed",
          "Stopped",
          "Unavailable",
        ].map(
          (s) =>
            count(s) > 0 && (
              <span key={s}>
                {count(s)} {s.toLowerCase()}
              </span>
            ),
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {span(elapsed)} elapsed · Last event {new Date(last).toLocaleString()}
        {!finished && (eta ? " · ~" + span(eta) + " left at current pace" : " · ETA unavailable")}
      </p>
      {stale && (
        <p role="status">
          No assignment events for {span(now - last)}. Check the active chat before retrying.
        </p>
      )}
      <details className="text-xs">
        <summary>
          {finished ? "Completion report" : "Progress report"} · {record.summary}
        </summary>
        <p className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words">
          {record.report}
        </p>
      </details>
      <details className="text-xs">
        <summary>How these counts are calculated</summary>
        <p>
          {record.total} planned assignments · {record.working} dispatched · {working} executing.
          Waiting and approval requests are separate. A returned result needs recorded checks or
          review to count as verified. Retries count once per assignment. Bars span dispatch through
          the last recorded event or finish, including waits.
        </p>
      </details>
    </>
  );
}
export function LiveAssignments({
  environment,
  primary,
  label,
}: {
  environment: EnvironmentId;
  primary: boolean;
  label: string;
}) {
  const goals = useEnvironmentQuery(
    serverEnvironment.goals({ environmentId: environment, input: {} }),
  );
  const runs = useEnvironmentQuery(
    serverEnvironment.taskRuns({ environmentId: environment, input: {} }),
  );
  const tasks = useOrbitQuery(["tasks"], load);
  const shells = useQuietThreadShells();
  const hidden = useHiddenThreadKeys();
  const operate = useEnvironmentScope(environment, AuthOrchestrationOperateScope);
  const feed = useOperations(primary);
  const [id, pick] = useState("");
  const [inspect, set] = useState("");
  const [controls, toggle] = useState(false);
  const [batch, expand] = useState("");
  const [filter, choose] = useState("");
  const local = useMemo(
    () =>
      shells.filter(
        (s) =>
          s.environmentId === environment &&
          !s.archivedAt &&
          !s.deletedAt &&
          !hidden.has(threadKey({ environmentId: environment, threadId: s.id })),
      ),
    [shells, environment, hidden],
  );
  const options = useMemo(() => {
    const names = new Map(local.map((s) => [s.id, s.title]));
    const titles = new Map(primary ? tasks.data?.map((t) => [t.id, t.title] as const) : []);
    const active = (g: Goal) =>
      g.status !== "stopped" && g.portions.some((p) => p.dispatchState !== "completed");
    return (goals.data?.goals ?? [])
      .filter(
        (g) =>
          g.portions.length &&
          !hidden.has(threadKey({ environmentId: environment, threadId: g.managerThreadId })),
      )
      .toSorted(
        (a, b) => Number(active(b)) - Number(active(a)) || b.updatedAt.localeCompare(a.updatedAt),
      )
      .map((goal) => ({
        goal,
        title:
          titles.get(goal.goalTaskId) || names.get(goal.managerThreadId) || goal.portions[0]!.title,
      }));
  }, [local, primary, tasks.data, goals.data, environment, hidden]);
  const goal = (id ? options.find((o) => o.goal.goalTaskId === id) : options[0])?.goal;
  if (!id && goal) pick(goal.goalTaskId);
  const rows = useMemo(() => {
    if (!goal) return [];
    const shells = new Map(local.map((s) => [s.id, s]));
    const byThread = new Map((runs.data?.runs ?? []).toReversed().map((r) => [r.threadId, r]));
    const assignments = teamAssignments(goal, runs.data?.runs ?? [], [], local);
    return assignments.filter((row, i) => {
      const p = goal.portions[i];
      if (!row.threadId) return true;
      if (hidden.has(threadKey({ environmentId: environment, threadId: row.threadId })))
        return false;
      const shell = shells.get(row.threadId);
      if (!shell || byThread.get(row.threadId)?.id !== row.attempt) {
        row.replySupported = false;
        row.runtimeId = undefined;
        row.model = p?.execution?.model;
        row.updatedAt =
          p?.execution?.finished ?? p?.execution?.lastActivity ?? row.startedAt ?? null;
        row.approval = false;
        if (row.decision !== "recovery") row.decision = undefined;
        if (p?.dispatchState === "running" && row.active) {
          row.status = "Thread not loaded";
          row.active = false;
        }
      } else if (p?.dispatchState === "running" && !row.needsHelp && row.active) {
        const status = shell.source.status;
        if (
          [
            "failed",
            "interrupted",
            "waiting",
            "completed",
            "cancelled",
            "rolled_back",
            "queued",
          ].includes(status)
        ) {
          row.active = false;
          row.status =
            status === "failed"
              ? "Failed"
              : status === "completed"
                ? "Waiting for handoff"
                : status === "queued"
                  ? "Queued"
                  : status === "waiting"
                    ? "Waiting"
                    : "Stopped";
        }
      }
      return true;
    });
  }, [goal, runs.data, local, environment, hidden]);
  const selected = rows.find((r) => JSON.stringify([goal?.goalTaskId, r.id]) === inspect);
  const shown = useMemo(
    () =>
      rows.filter(
        (r) =>
          rows.length <= 5 || (r.name + " " + r.title).toLowerCase().includes(filter.toLowerCase()),
      ),
    [rows, filter],
  );
  const sync = useEffectEvent(() => {
    if (document.hidden || !navigator.onLine) return;
    if (!goals.isPending) goals.refresh();
    if (!runs.isPending) runs.refresh();
  });
  useEffect(() => {
    sync();
    const resume = () => sync();
    const timer = window.setInterval(resume, 15000);
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [environment]);
  const refreshed = Math.min(goals.dataUpdatedAt, runs.dataUpdatedAt);
  const error = goals.error || runs.error;
  const activeOps = feed.rows.filter((o) => !o.end || o.attention);
  return (
    <section className="bt-panel space-y-3" aria-label="Assignment activity">
      <div className="bt-toolbar">
        <strong>Team activity · {label}</strong>
        <span className="text-xs text-muted-foreground">
          {error
            ? "Sync unavailable"
            : refreshed
              ? "Connected · Synced " + new Date(refreshed).toLocaleTimeString()
              : "Syncing…"}
        </span>
        <button
          type="button"
          className="bt-action"
          disabled={goals.isPending || runs.isPending}
          onClick={() => {
            goals.refresh();
            runs.refresh();
            if (primary) {
              void refreshOperations();
            }
          }}
        >
          <RefreshCw size={13} />
          Refresh
        </button>
        {primary && <TimelineButton />}
      </div>
      {error && <p role="alert">Assignment data unavailable. {error}</p>}
      {!error && options.length > 0 && (
        <select
          aria-label="Team goal"
          className="w-full rounded-lg border bg-transparent p-2"
          value={goal?.goalTaskId ?? ""}
          onChange={(e) => {
            pick(e.target.value);
            set("");
            toggle(false);
            choose("");
          }}
        >
          {!goal && <option value="">Select a goal</option>}
          {options.map((o) => (
            <option key={o.goal.goalTaskId} value={o.goal.goalTaskId}>
              {o.title} · {new Date(o.goal.createdAt).toLocaleString()}
            </option>
          ))}
        </select>
      )}
      {!error && refreshed > 0 && !options.length && (
        <p className="text-xs text-muted-foreground">
          Delegated goals will appear here. Live chats and machine activity are below.
        </p>
      )}
      {!error && goal && rows.length === goal.portions.length && (
        <>
          <Progress goal={goal} rows={rows} />
          <TeamForecast goal={goal} environmentId={environment} />
          {rows.length > 5 && (
            <input
              aria-label="Filter assignments"
              type="search"
              className="w-full rounded-md border px-2 py-1"
              placeholder="Find an agent or assignment"
              value={filter}
              onChange={(e) => choose(e.target.value)}
            />
          )}
          {!shown.length && <p>No assignments match this filter.</p>}
          <AssignmentBars
            rows={shown}
            goal={goal}
            selected={selected?.id}
            select={(key) =>
              set(key === selected?.id ? "" : JSON.stringify([goal.goalTaskId, key]))
            }
          />
          {selected && (
            <Segment
              key={inspect}
              row={selected}
              goal={goal}
              environment={environment}
              operate={operate}
            />
          )}
          {operate && primary && (
            <>
              <button
                type="button"
                className="bt-action"
                aria-expanded={controls}
                onClick={() => toggle(!controls)}
              >
                Project controls and checkpoints
              </button>
              {controls && (
                <GoalPanel
                  key={goal.goalTaskId}
                  goal={goal}
                  tasks={tasks.data ?? []}
                  compactApproved
                />
              )}
            </>
          )}
        </>
      )}
      {goal && rows.length !== goal.portions.length && (
        <p>Some assignments are hidden. Full team details unavailable.</p>
      )}
      {feed.offline && <p>Operation updates unavailable.</p>}
      {activeOps.map((op) => (
        <div key={op.id} className="space-y-2">
          <OperationLink row={op} />
          {operate && primary && (
            <button
              type="button"
              className="bt-action"
              aria-expanded={batch === op.id}
              onClick={() => expand(batch === op.id ? "" : op.id)}
            >
              Inspect items and recovery controls
            </button>
          )}
          {operate && primary && batch === op.id && (
            <Suspense fallback={<p>Loading operation…</p>}>
              <OperationRun id={op.id} row={op} environment={environment} now={feed.now} />
            </Suspense>
          )}
        </div>
      ))}
    </section>
  );
}
