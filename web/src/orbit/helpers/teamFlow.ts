import type { Goal, OrchestrationV2Subagent, TaskRun, ThreadId } from "@orbit/contracts";
import type { EnvironmentThreadShell } from "@orbit/client-runtime/state/models";
import * as DateTime from "effect/DateTime";
import { teamAssignments, type TeamAssignment } from "./teamActivity";

import { recoveryGroup } from "@orbit/shared/goalProgress";

export function decisionGroups(rows: readonly TeamAssignment[], goal?: Goal | null) {
  const groups = new Map<string, {detail:string|null; members:TeamAssignment[]}>();
  for (const row of rows) {
    const part = goal?.portions.find(p=>p.assignmentId===row.id);
    const detail = part && row.needsHelp && !row.approval && row.decision!=="answer" && row.decision!=="approval" ? recoveryGroup(part) : null;
    const key = detail ? "group:"+detail : "row:"+row.id;
    const entry = groups.get(key) ?? {detail,members:[]};
    entry.members.push(row);
    groups.set(key,entry);
  }
  return [...groups.values()];
}

export const phases = ["Working", "Review", "Waiting", "Done", "Failed", "Stopped"] as const;
export type Phase = typeof phases[number];

export function phase(row: TeamAssignment): Phase {
  if (row.needsHelp || row.approval) return "Review";
  if (row.status === "Failed" || row.delivery === "Failed") return "Failed";
  if (["Cancelled", "Interrupted", "Stopped"].includes(row.status)) return "Stopped";
  if (["Result returned", "Done"].includes(row.status)) return "Done";
  if (row.status === "Pending" || row.status === "Queued" || row.status.startsWith("Waiting")) return "Waiting";
  return row.active ? "Working" : "Waiting";
}

export function failureText(row: TeamAssignment) {
  const reason = row.result?.split("\n")[0]?.trim();
  if (/workspace is out of credits/i.test(reason ?? "")) {
    return "Workspace out of credits. Ask the workspace owner to refill credits before retrying.";
  }
  return reason || "Open this assignment to inspect the last recorded step.";
}

export function decisionText(row: TeamAssignment) {
  if (row.approval) return "Approve or decline the tool request in this chat.";
  if (row.decision === "answer") return "Answer the agent’s question in this chat.";
  if (row.decision === "recovery" && row.resolution) return row.resolution;
  if (row.decision === "recovery") {
    if (/^An interrupted command/.test(row.description)) {
      const warning = row.description.split("Last completed step:")[0]!.trim();
      return /partial edits/i.test(warning) ? warning : warning + " Check for partial edits before resuming.";
    }
    if (/^(Provider limit reached|The provider refused access|Review the requested access|The original provider|Sign in|Check prior actions|The final recorded check|Independent review|The assignment already used|The assignment failed\.)/.test(row.description)) {
      return row.description.split("Last completed step:")[0]?.trim() || row.description;
    }
    if (/interrupt/i.test(row.description)) return "Check for partial edits before resuming this interrupted assignment.";
    if (/fail/i.test(row.description)) return "Review the failed attempt before resuming or reassigning it.";
    return row.description.split("Last completed step:")[0]?.trim() || "Review the assignment before resuming.";
  }
  return "Review the agent’s request in this chat.";
}

export function phaseLabel(row: TeamAssignment) {
  if (row.approval) return "Approval requested";
  if (row.decision === "answer") return "Answer needed";
  if (row.decision === "recovery") return /fail/i.test(row.description) ? "Failed · review" : "Review before retry";
  return row.status;
}

const time = (row: TeamAssignment) => Date.parse(row.startedAt ?? row.updatedAt ?? "") || 0;

export function teamFlow(
  goal: Goal | null,
  runs: readonly TaskRun[],
  managerId: ThreadId,
  delegates: readonly OrchestrationV2Subagent[],
  starterDelegates: readonly OrchestrationV2Subagent[],
  shells: readonly EnvironmentThreadShell[],
  managerRun?: { id: string; delegatedTaskId?: string | undefined },
) {
  const newest = new Map<string, OrchestrationV2Subagent>();
  for (const agent of [...delegates, ...starterDelegates]) {
    const id = agent.childThreadId && !agent.remoteChild ? agent.childThreadId : agent.id;
    const old = newest.get(id);
    const start = (a: OrchestrationV2Subagent) => DateTime.toEpochMillis(a.startedAt ?? a.updatedAt);
    if (!old || start(agent) >= start(old)) newest.set(id, agent);
  }
  const coordinator = starterDelegates.find(child => child.childThreadId === managerId &&
    child.id === managerRun?.delegatedTaskId) ?? newest.get(managerId);
  newest.delete(managerId);
  const members = [...newest.values()];
  const assigned = teamAssignments(goal, runs, members, shells, managerId);
  const planIds = new Set(goal?.portions.map((part, i) => part.assignmentId ?? String(i)));
  const goalTime = goal ? Date.parse(goal.updatedAt) : 0;
  const handoff = coordinator?.startedAt ? DateTime.toEpochMillis(coordinator.startedAt) : 0;
  const resumed = goal && handoff > goalTime && goal.status !== "proposed" &&
    !goal.portions.some(p => p.dispatchState === "running" || p.dispatchState === "queued");
  let lead: TeamAssignment | undefined;
  if (coordinator && (resumed || !goal)) {
    lead = teamAssignments(null, [], [coordinator], shells)[0]!;
    if (managerRun?.delegatedTaskId === coordinator.id) lead.runtimeId = managerRun.id;
    const run = runs.find(r => r.threadId === managerId && r.taskId === goal?.goalTaskId);
    lead.name = run?.routing?.name || lead.name;
    lead.originThread = coordinator.threadId;
    const agent = goal?.managerAgentId ?? run?.agentId;
    if (agent) lead.agentId = agent;
    assigned.unshift(lead);
  }
  const latest = assigned.filter(row => row.batchId && !planIds.has(row.id) && (!lead || row.originThread !== managerId))
    .reduce<TeamAssignment | undefined>((prev, row) => !prev || time(row) > time(prev) ? row : prev, undefined);
  const rows: TeamAssignment[] = [];
  const earlier: TeamAssignment[] = [];
  for (const row of assigned) {
    const plan = planIds.has(row.id);
    const pending = row.approval || row.decision === "answer";
    const fromManager = row.originThread === managerId;
    const currentBatch = lead && fromManager ? lead.runtimeId : latest?.batchId;
    const newerBatch = lead && latest && latest !== lead && time(latest) > handoff;
    const older = plan ? resumed : !row.active && row.status !== "Waiting" && row.batchId &&
      ((currentBatch && row.batchId !== currentBatch) || (fromManager && newerBatch) ||
        time(row) < (resumed ? handoff : goalTime));
    if (pending) row.needsHelp = true;
    (older && !pending ? earlier : rows).push(row);
  }
  return { rows, earlier };
}
