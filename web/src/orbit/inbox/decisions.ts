import { botRetrying } from "@orbit/shared/goalProgress";
import { useMemo, useSyncExternalStore } from "react";
import type { Goal, ThreadId, TaskRun, EnvironmentId } from "@orbit/contracts";
import type { OperationSummary } from "@orbit/shared/operation";
import { threadKey } from "@orbit/client-runtime/state/entities";
import { useHiddenThreadKeys, useQuietThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentQuery } from "../../state/query";
import { macDesktop } from "../../lib/macDefaults";
import { goalDecision, pendingGoalStatus } from "../helpers/goalModel";
import type { Task } from "../api";

const key = "orbit.inbox.snoozes.v1";
let fallback: string | null = null;
function read() {
  try {
    return fallback ?? localStorage.getItem(key) ?? "[]";
  } catch {
    return fallback ?? "[]";
  }
}
function entries(raw: string): Map<string, number> {
  try {
    return new Map<string, number>(JSON.parse(raw));
  } catch {
    return new Map();
  }
}
export function deferDecision(id: string, until: number) {
  const times = entries(read());
  times.set(id, until);
  const next = JSON.stringify([...times].filter(([, time]) => time > Date.now()));
  try {
    localStorage.setItem(key, next);
    fallback = null;
  } catch {
    fallback = next;
  }
  window.dispatchEvent(new Event(key));
}
function current() {
  const raw = read();
  return JSON.stringify([...entries(raw)].filter(([, time]) => time > Date.now()));
}
function subscribe(change: () => void) {
  let timer: number | undefined;
  function schedule() {
    window.clearTimeout(timer);
    const next = Math.min(...entries(current()).values());
    if (Number.isFinite(next))
      timer = window.setTimeout(update, Math.min(2147483647, Math.max(1, next - Date.now() + 1)));
  }
  function update() {
    schedule();
    change();
  }
  schedule();
  window.addEventListener(key, update);
  window.addEventListener("storage", update);
  window.addEventListener("focus", update);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener(key, update);
    window.removeEventListener("storage", update);
    window.removeEventListener("focus", update);
  };
}
export type Decision = {
  id: string;
  group: string;
  parent?: string;
  title: string;
  reason: string;
  time: string;
  until?: number | undefined;
  thread?: ThreadId;
  task?: Task;
  goal?: Goal;
  operation?: OperationSummary;
};
/** The lists of the Inbox, in their order. The approvals of useApprovalGroups come after them. */
const TYPES = ["Plans", "Questions", "Stopped work", "Tasks", "Operations"] as const;
export const typeOf = (row: Decision): (typeof TYPES)[number] =>
  row.goal ? (row.goal.portions.some((part) => part.dispatchState === "needs_attention") && row.goal.status === "approved" ? "Stopped work" : "Plans")
    : row.thread ? "Questions" : row.task ? "Tasks" : "Operations";
export const byType = (a: Decision, b: Decision): number => TYPES.indexOf(typeOf(a)) - TYPES.indexOf(typeOf(b));
const noRuns: readonly TaskRun[] = [];
export function useDecisions(
  environmentId: EnvironmentId | null,
  tasks: readonly Task[],
  goals: readonly Goal[],
  operations: readonly OperationSummary[],
) {
  const shells = useQuietThreadShells();
  const hidden = useHiddenThreadKeys();
  const connected = useEnvironments().environments.some(
    (e) => e.environmentId === environmentId && e.connection.phase === "connected",
  );
  const runs = useEnvironmentQuery(
    macDesktop && environmentId ? serverEnvironment.taskRuns({ environmentId, input: { latestByTaskAndThread: true } }) : null,
  );
  const list = runs.data?.runs ?? noRuns;
  const snoozes = useSyncExternalStore(subscribe, current, () => "[]");
  return useMemo(() => {
    const pending: Decision[] = [],
      later: Decision[] = [],
      recovering: Goal[] = [],
      recoveringTasks: { task: Task; reason: string }[] = [],
      verified = new Set<string>(),
      returnedTeams = new Map<string, Goal>(),
      routed = new Set<string>(),
      reports: Task[] = [];
    const times = entries(snoozes);
    const hiddenThreads = new Set(
      shells
        .filter(
          (s) =>
            s.environmentId === environmentId &&
            (s.archivedAt ||
              s.deletedAt ||
              hidden.has(threadKey({ environmentId: s.environmentId, threadId: s.id }))),
        )
        .map((s) => s.id),
    );
    const add = (item: Decision) => {
      const id = JSON.stringify([environmentId, item.id]);
      const until = times.get(id);
      (until ? later : pending).push({ ...item, id, until });
    };
    const byTask = new Map(tasks.map((t) => [t.id, t]));
    const parents = new Map<string, string>();
    const runByThread = new Map<string, TaskRun>();
    const ran = new Map<string, ThreadId>();
    for (const r of list) {
      if (!runByThread.has(r.threadId)) runByThread.set(r.threadId, r);
      if (!ran.has(r.taskId)) ran.set(r.taskId, r.threadId);
    }
    for (const g of goals) {
      parents.set(g.goalTaskId, g.goalTaskId);
      for (const p of g.portions) {
        if (p.startedTaskId) parents.set(p.startedTaskId, g.goalTaskId);
        for (const previous of p.previousAssignments ?? []) {
          if (previous.startedTaskId) parents.set(previous.startedTaskId, g.goalTaskId);
        }
      }
    }
    const requested = new Set<string>();
    if (macDesktop && environmentId && connected) {
      const local = shells.filter(
        (s) =>
          s.environmentId === environmentId &&
          !s.deletedAt &&
          !s.archivedAt &&
          !hidden.has(threadKey({ environmentId, threadId: s.id })),
      );
      const names = new Map(local.map((s) => [s.id, s.title]));
      const nested = new Set(
        local
          .filter((s) => s.hasPendingApprovals || s.hasPendingUserInput)
          .map((s) => s.lineage.parentThreadId),
      );
      for (const s of local) {
        const reason = s.hasPendingApprovals
          ? "Approval requested"
          : s.hasPendingUserInput
            ? "Answer requested"
            : s.pendingSubagentRequest && !nested.has(s.id)
              ? "Delegated request"
              : (s.pendingGuestMessageCount ?? 0) > 0
                ? "Guest request"
                : "";
        if (!reason) continue;
        const taskId = runByThread.get(s.id)?.taskId;
        if (taskId) requested.add(taskId);
        const parent = taskId && (parents.get(taskId) ?? byTask.get(taskId)?.parentId);
        const group =
          (parent && byTask.get(parent)?.title) ||
          (s.lineage.parentThreadId && names.get(s.lineage.parentThreadId)) ||
          "Chats";
        add({
          id: JSON.stringify(["chat", s.id, s.source.latestRunId, reason, s.updatedAt]),
          thread: s.id,
          parent: parent || s.lineage.parentThreadId || "chats",
          title: s.title,
          reason,
          group,
          time: s.updatedAt,
        });
      }
      for (const g of goals) {
        if (
          hiddenThreads.has(g.managerThreadId) ||
          (g.starterThreadId && hiddenThreads.has(g.starterThreadId))
        )
          continue;
        if (g.status === "approved" && g.portions.length && !requested.has(g.goalTaskId) &&
            g.portions.every(p => p.dispatchState === "completed" && p.notified && p.result?.trim())) {
          returnedTeams.set(g.goalTaskId, g);
        }
        const p = g.portions.filter(
          (p) =>
            p.dispatchState === "needs_attention" &&
            !botRetrying(p) &&
            !p.execution?.paused &&
            !requested.has(p.startedTaskId ?? ""),
        );
        const approval = goalDecision(g);
        // Its row below is the only one: the goal task must not also show as a task report or a failure.
        if (approval) routed.add(g.goalTaskId);
        const reason =
          approval ||
          (pendingGoalStatus(g)?.label === "Review pilot" ? "Review pilot" : "") ||
          (g.status === "approved" && p.length
            ? p[0]?.dispatchError || "Work stopped before it finished. Check it, then retry."
            : "");
        const title = byTask.get(g.goalTaskId)?.title || g.portions[0]?.title || "Team plan";
        if (reason)
          add({
            id: JSON.stringify([
              "goal",
              g.goalTaskId,
              g.status,
              p.length
                ? p.map((part) => [part.assignmentId, part.lastRunId, part.startedTaskId])
                : g.updatedAt,
            ]),
            parent: approval ? "goal-approvals" : g.goalTaskId,
            group: approval ? "Goal approvals" : title,
            goal: g,
            title,
            reason,
            time: g.updatedAt,
          });
        if (
          g.status === "approved" &&
          !g.portions[0]?.supervision?.paused &&
          g.portions.some(isRecovering)
        )
          recovering.push(g);
      }
      const latest = new Map(local.map(s => [s.id, s.source.latestRunId]));
      for (const t of tasks) {
        const thread = ran.get(t.id);
        if (requested.has(t.id) || (thread && hiddenThreads.has(thread))) {
          routed.add(t.id);
          continue;
        }
        const run = thread && runByThread.get(thread);
        const own = run && run.taskId === t.id ? run : undefined;
        const outcome = own?.inbox && (!thread || !latest.get(thread) || latest.get(thread) === own.inbox.runtimeId)
          ? own.inbox : undefined;
        if (parents.has(t.id) || t.labels.some(l => l.startsWith("wf:")) || own?.id.startsWith("workflow-step:")) {
          if (!returnedTeams.has(t.id) && !routed.has(t.id) && t.state === "needs-you" && !t.labels.includes("from-chat")) reports.push(t);
          continue;
        }
        if (t.state === "done") {
          if (outcome?.kind === "verified") verified.add(t.id);
          continue;
        }
        if (t.state === "held" || t.state === "queued") continue;
        if (outcome?.kind === "recovering" || (own?.recovered && t.state === "running" && !outcome)) {
          routed.add(t.id);
          recoveringTasks.push({ task: t, reason: outcome?.reason || "Resuming with the same agent" });
          continue;
        }
        if (!outcome && t.labels.includes("from-chat")) continue;
        if (!runs.data || (t.state !== "needs-you" && t.state !== "failed" &&
            outcome?.kind !== "review" && outcome?.kind !== "failed")) continue;
        if (outcome?.kind === "verified") continue;
        routed.add(t.id);
        add({
          id: "task/" + t.id + "/" + (outcome?.runtimeId ?? t.updatedAt),
          title: t.title,
          reason: outcome?.reason || (t.state === "failed"
            ? "Run failed. Inspect the last step before retrying."
            : thread ? "Review the result. No verified completion is available." : "Board decision"),
          group: (t.parentId && byTask.get(t.parentId)?.title) || "Board",
          parent: t.parentId || "board",
          task: t,
          time: t.updatedAt,
        });
      }
      for (const op of operations)
        if (op.attention)
          add({
            id: "batch/" + op.id + "/" + op.decisions + "/" + op.blocked + "/" + op.retries,
            group: "Operations",
            operation: op,
            title: op.name,
            time: new Date(op.started).toISOString(),
            reason: op.hold || op.recommendation || "Review blocked work",
          });
    }
    return {
      pending,
      later,
      recovering,
      recoveringTasks,
      routed,
      verified,
      returnedTeams,
      reports,
      visibleThread(id: ThreadId | undefined | null) {
        if (!connected || !environmentId || !id || hiddenThreads.has(id) || hidden.has(threadKey({environmentId,threadId:id}))) return undefined;
        return id;
      },
      latestThreads: ran,
      connected,
      unavailable: !!runs.error,
      loading: !runs.data && !runs.error,
    };
  }, [
    snoozes,
    list,
    runs.data,
    runs.error,
    connected,
    goals,
    tasks,
    shells,
    hidden,
    environmentId,
    operations,
  ]);
}
export function isRecovering(p: Goal["portions"][number]) {
  return (
    botRetrying(p) ||
    (!p.execution?.paused &&
    (p.dispatchState === "queued" || p.dispatchState === "running") &&
    !!(
      p.previousAssignments?.length ||
      p.execution?.resumed ||
      p.execution?.correction ||
      (p.checkAfter && p.dispatchError)
    ))
  );
}
