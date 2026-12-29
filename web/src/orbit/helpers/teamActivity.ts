import { botRetrying, decisionTextFor, goalProgress } from "@orbit/shared/goalProgress";
import { processPriority } from "./processPriority";
import type { Goal, OrchestrationV2Subagent, TaskRun, ThreadId } from "@orbit/contracts";
import * as DateTime from "effect/DateTime";
import { formatSubagentDisplayTitle } from "@orbit/client-runtime/state/subagent-display";
import type { EnvironmentThreadShell } from "@orbit/client-runtime/state/models";
import { isProviderNativeSubagentThread } from "@orbit/contracts";
import { portionColors } from "../../components/chat/agentIdentityColor";
import { stopLabel } from "./goalModel";
import { runView } from "./taskRun";

export interface TeamAssignment {
  taskId?:string|undefined;
  resolution?:string|undefined;
  verifiedBy?:string|undefined;
  runtimeId?: string | undefined;
  batchId?: string | undefined;
  decision?: "approval" | "answer" | "recovery" | undefined;
  /** Set when the part did not finish. `description` holds the reason. */
  stop?: "Failed" | "Stopped" | undefined;
  reported?: string | undefined;
  id: string;
  agentId?: string;
  name: string;
  title: string;
  description: string;
  status: string;
  active: boolean;
  approval?: boolean;
  needsHelp: boolean;
  threadId: ThreadId | null;
  updatedAt: string | null;
  replySupported: boolean;
  color: string;
  result?: string | null;
  prerequisiteIds?: readonly string[];
  prerequisites?: readonly string[];
  originThread?: ThreadId | undefined;
  recovered?: boolean | undefined;
  attempt?: string | undefined;
  attemptCount?: number;
  startedAt?: string | undefined;
  delivery?: string;
  ready?: boolean;
  model?: string | undefined;
  native?: boolean;
  remote?: NonNullable<OrchestrationV2Subagent["remoteChild"]>;
  queueNote?: string;
  origin?: string;
  history?: readonly string[];
}

/** Goal portions and delegated threads can describe the same handoff. Prefer
 * the goal identity so queued work keeps the same row when its chat opens. */
export function teamAssignments(
  goal: Goal | null,
  runs: readonly TaskRun[],
  delegates: readonly OrchestrationV2Subagent[],
  shells: readonly EnvironmentThreadShell[],
  originThreadId?: ThreadId,
): TeamAssignment[] {
  const byThread = new Map(shells.map(shell => [shell.id, shell]));
  const byChild = new Map(delegates.map(agent => [agent.childThreadId, agent]));
  const rows: TeamAssignment[] = [];
  const progress=goal && goalProgress(goal);
  const colors = portionColors(goal?.portions ?? []);
  const attemptsByTask = new Map<string, TaskRun[]>();
  if (goal?.portions.length) for (const run of runs) {
    const attempts = attemptsByTask.get(run.taskId) ?? [];
    attempts.push(run);
    attemptsByTask.set(run.taskId, attempts);
  }
  for (const [index, part] of (goal?.portions ?? []).entries()) {
    const attempts = (part.startedTaskId && attemptsByTask.get(part.startedTaskId)) || [];
    const run = attempts
      .reduce<TaskRun | undefined>((latest, next) =>
        !latest || Date.parse(next.startedAt) > Date.parse(latest.startedAt) ? next : latest, undefined);
    const threadId = run?.threadId ?? null;
    const shell = threadId && byThread.get(threadId);
    const child = threadId && byChild.get(threadId);
    const childUpdate = child ? DateTime.formatIso(child.updatedAt) : null;
    const state = part.dispatchState;
    const view = runView(shell?.source.status ?? run?.history?.status ?? undefined,
      Boolean(shell?.hasPendingApprovals || shell?.hasPendingUserInput));
    let status = run ? view.label : "Assigned";
    if (state === "queued") status = "Queued";
    const prerequisites = (part.dependsOn ?? []).flatMap(i => goal?.portions[i] ?? []);
    if (state === "waiting") {
      const required = prerequisites.filter(p => p.dispatchState !== "completed");
      status = required.length ? "Waiting for " + required.map(p => p.title).join(", ") : "Waiting";
    }
    if (state === "running" && !view.active) status = "Running";
    const offline = state === "running" && part.dispatchError?.startsWith("Waiting for the original provider");
    if (offline) status = "Waiting for provider";
    if (state === "completed") status = "Result returned";
    const retrying = botRetrying(part);
    if (retrying) status = "Retrying";
    else if (state === "needs_attention" || (state === "running" && view.label === "Needs you")) status = "Needs you";
    if ((part.execution?.paused || goal?.status === "stopped") && state !== "completed") status = "Stopped";
    const native = child?.origin === "provider_native" || Boolean(shell && isProviderNativeSubagentThread(shell.source));
    const source = part.sourceAgentId && part.sourceAgentId !== part.agentId
      ? goal?.portions.find(item => item.agentId === part.sourceAgentId)?.agentName ?? part.sourceAgentId : null;
    rows.push({
      ...(source ? { origin: "Permanent teammate copied from " + source } : {}),
      ...(status === "Queued" ? { queueNote: part.checkAfter && part.dispatchError ? part.dispatchError+" Next check after "+new Date(part.checkAfter).toLocaleTimeString()+".":part.queueReason === "workspace_busy"
        ? "Waiting for the workspace writer to finish. Orbit will retry automatically."
        : part.queueReason === "concurrency_limit" ? "Waiting for a run slot. Orbit will retry automatically."
        : "Waiting for the scheduler to start this assignment." } : {}),
      history: part.previousAssignments?.map(previous => previous.agentName + " · " + previous.reason) ?? [],
      prerequisiteIds: (part.dependsOn ?? []).map(i => goal?.portions[i]?.assignmentId ?? String(i)),
      originThread:run?.originThreadId,recovered:run?.recovered,
      attemptCount: attempts.length, startedAt: run?.startedAt,
      delivery: state==="queued"&&part.checkAfter?"Queued":offline?"Waiting for provider":state==="completed"?"Returned":part.dispatchError?"Dispatch error":run?.history?.status==="failed"?"Failed":status==="Stopped"?"Stopped":
        state==="running"?"Running":shell?"Chat linked":run?"Dispatched":state==="queued"?"Queued":state==="waiting"?"Waiting":"Assigned",
      ready: goal?.status==="approved"&&!!part.approved&&!run&&!part.dispatchError&&
        (state==="queued"||state===undefined)&&prerequisites.length===(part.dependsOn??[]).length&&prerequisites.every(p=>p.dispatchState==="completed"),
      attempt: run?.id ?? part.lastRunId, model: shell?.modelSelection?.model,
      prerequisites: prerequisites.map(p => p.title), native,
      taskId:part.startedTaskId??undefined, id: part.assignmentId ?? String(index), agentId: part.agentId, title: part.title, name: part.agentName,
      verifiedBy: progress?.rows[index]?.verified ? progress.rows[index]?.label : undefined,
      resolution: part.execution && state==="needs_attention" ? decisionTextFor(part) : undefined,
      description: part.dispatchError ?? part.instructions, status, color: colors[index]!,
      decision: shell?.hasPendingApprovals ? "approval" : shell?.hasPendingUserInput ? "answer"
        : state === "needs_attention" && !retrying && !part.execution?.paused ? "recovery" : undefined,
      stop: state === "needs_attention" && status === "Needs you" && !shell?.hasPendingApprovals && !shell?.hasPendingUserInput
        ? stopLabel(part.dispatchError) : undefined,
      runtimeId: run?.history?.runtimeId ?? shell?.latestRun?.runId,
      active: !offline && !part.execution?.paused && goal?.status !== "stopped" && (state === "running" || (state === undefined && view.active)),
      approval: Boolean(shell && shell.hasPendingApprovals),
      needsHelp: status === "Needs you", threadId,
      replySupported: threadId !== null && !native && !shell?.archivedAt && !shell?.deletedAt,
      updatedAt: run?.history?.completedAt ?? (child?.completedAt ? childUpdate : shell?.updatedAt) ??
        childUpdate ?? part.execution?.lastActivity ?? run?.startedAt ?? null,
      result: part.result ?? child?.result ?? null,
    });
  }
  const linked = new Set(rows.map(row => row.threadId));
  for (const agent of delegates) {
    if (agent.childThreadId && linked.has(agent.childThreadId)) continue;
    const shell = agent.childThreadId && !agent.remoteChild ? byThread.get(agent.childThreadId) : undefined;
    const title = formatSubagentDisplayTitle(agent.title ?? agent.prompt) || "Delegated task";
    const status = agent.status === "completed" ? "Result returned" :
      agent.status === "waiting" ? "Waiting" : agent.status[0]!.toUpperCase() + agent.status.slice(1);
    rows.push({
      ...(agent.remoteChild ? {
        remote:agent.remoteChild,
        origin:"Runs on "+agent.remoteChild.label+(agent.remoteChild.stoppedThere===false?" · Stop pending on that machine":""),
      }:{}),
      originThread: shell?.lineage?.parentThreadId ?? agent.threadId ?? originThreadId,
      attempt: shell?.latestRun?.runId, model: shell?.modelSelection?.model ?? agent.model ?? undefined,
      decision: shell?.hasPendingApprovals ? "approval" : shell?.hasPendingUserInput ? "answer" : undefined,
      batchId: agent.runId ?? undefined, runtimeId: shell?.latestRun?.runId,
      startedAt: agent.startedAt ? DateTime.formatIso(agent.startedAt) : undefined,
      reported: agent.progress,
      native: agent.origin === "provider_native", id: agent.id, name: shell?.title || title, title, description: agent.progress ?? agent.prompt,
      approval: Boolean(shell && shell.hasPendingApprovals),
      status, needsHelp: Boolean(shell?.hasPendingApprovals || shell?.hasPendingUserInput),
      active: agent.status === "running" || agent.status === "pending",
      threadId: agent.childThreadId, updatedAt: shell && ["running", "pending", "waiting"].includes(agent.status) &&
        Date.parse(shell.updatedAt) > DateTime.toEpochMillis(agent.updatedAt)
        ? shell.updatedAt : DateTime.formatIso(agent.updatedAt),
      replySupported: agent.origin === "app_owned" && !!agent.childThreadId && !shell?.archivedAt && !shell?.deletedAt,
      color: "[--agent-ink:var(--foreground)]", result: agent.result,
    });
  }
  // A direct handoff can have a task run without a goal or provider subagent.
  // Only include the latest attempt from this conversation, never the project backlog.
  if (originThreadId) {
    const latest = new Map<string, TaskRun>();
    for (const run of runs) {
      if (!run.originThreadId || run.threadId === originThreadId || run.threadId === run.originThreadId) continue;
      const previous = latest.get(run.taskId);
      if (!previous || Date.parse(previous.startedAt) < Date.parse(run.startedAt)) {
        latest.set(run.taskId, run);
      }
    }
    // Walk actual handoffs, never dependency edges or the reporting hierarchy.
    const children = new Map<ThreadId, TaskRun[]>();
    for (const run of latest.values()) {
      if (!run.originThreadId) continue;
      const list = children.get(run.originThreadId) ?? [];
      list.push(run);
      children.set(run.originThreadId, list);
    }
    const parents = new Set<ThreadId>(goal ? [] : [originThreadId]);
    for (const row of rows) if (row.threadId && !row.remote) parents.add(row.threadId);
    for (const parent of parents) for (const run of children.get(parent) ?? []) {
      if (goal && run.taskId === goal.goalTaskId) continue;
      const since = rows.find(row => row.threadId === parent)?.startedAt;
      if (since && Date.parse(run.startedAt) < Date.parse(since)) continue;
      const existing = rows.find(row => row.threadId === run.threadId);
      if (existing) {
        if (!existing.taskId) {
          existing.originThread = parent;
          existing.attempt = run.id;
          existing.taskId = run.taskId;
          existing.name = run.routing?.name ?? existing.name;
        }
        continue;
      }
      const shell = byThread.get(run.threadId);
      if (shell?.archivedAt || shell?.deletedAt) continue;
      parents.add(run.threadId);
      const needsHelp = Boolean(shell?.hasPendingApprovals || shell?.hasPendingUserInput);
      const raw = shell?.source.status ?? run.history?.status ?? undefined;
      const view = runView(raw, needsHelp);
      const title = run.history?.title || shell?.title || "Delegated task";
      rows.push({
        decision: shell?.hasPendingApprovals ? "approval" : shell?.hasPendingUserInput ? "answer" : undefined,
        runtimeId: run.history?.runtimeId ?? shell?.latestRun?.runId,
        id: run.id, taskId: run.taskId, attempt: run.id, threadId: run.threadId,
        ...(run.agentId ? {agentId: run.agentId} : {}),
        name: run.routing?.name ?? "Agent", title, description: title,
        status: raw === "queued" ? "Queued" : view.label === "Done" ? "Result returned" : view.label,
        active: view.active && raw !== "queued", needsHelp, approval: Boolean(shell?.hasPendingApprovals),
        startedAt: run.startedAt, updatedAt: run.history?.completedAt ?? shell?.updatedAt ?? run.startedAt,
        model: shell?.modelSelection?.model, originThread: parent,
        color: "[--agent-ink:var(--foreground)]", replySupported: false,
      });
    }
  }
  return rows;
}

export function liveTeam(rows: readonly TeamAssignment[]) {
  const rank = (row: TeamAssignment) => processPriority({
    approval: !!row.approval, input: row.needsHelp, active:row.active,
    failed: row.status === "Failed", waiting: row.status.startsWith("Waiting") || row.status === "Queued" || row.status === "Pending"
  });
  return rows.filter(row => rank(row) < 6).sort((a,b) => rank(a)-rank(b));
}

export function currentTeamStep(rows: readonly TeamAssignment[]): string | null {
  const approval = rows.find(row => row.approval);
  if (approval) return approval.name + " needs approval";
  const needsHelp = rows.find(row => row.needsHelp);
  if (needsHelp) return `${needsHelp.name} ${needsHelp.stop?.toLowerCase() ?? "needs you"}`;
  const active = rows.find(row => row.active);
  if (active) return active.name === active.title ? active.title : `${active.name} · ${active.title}`;
  const waiting = rows.find(row => row.status.startsWith("Waiting") || row.status === "Queued");
  if (waiting) return `${waiting.title} · ${waiting.status}`;
  return null;
}

// A completed turn is evidence for one assignment, never a project verdict.
export function teamSummary(rows: readonly TeamAssignment[]) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const label = row.needsHelp && row.decision === "recovery" ? (row.stop ?? "Stopped").toLowerCase()
      : row.approval ? "awaiting approval" : row.needsHelp && row.decision === "answer" ? "awaiting an answer"
      : row.needsHelp ? "needs you" : row.status.startsWith("Waiting") ? "waiting"
      : row.active ? "working" : row.status === "Result returned" ? "returned" : row.status.toLowerCase();
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([label, count]) =>
    count + " " + (label === "needs you" && count > 1 ? "need you" : label)
  ).join(" · ");
}
