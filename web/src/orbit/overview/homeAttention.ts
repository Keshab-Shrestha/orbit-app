import type { EnvironmentId, Goal, TaskRun, ThreadId } from "@orbit/contracts";
import type { EnvironmentThreadShell } from "@orbit/client-runtime/state/models";

import { goalDecision } from "../helpers/goalModel";
import type { NeedsYouItem } from "../api";
import { latestRunByTask } from "../helpers/taskRunLane";

export interface HomeAttentionItem extends NeedsYouItem {
  readonly recovery?: boolean;
  readonly related?: readonly HomeAttentionItem[];
  readonly group?: string;
  readonly groupStart?: boolean;
  readonly target?: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
  readonly run?: TaskRun;
  readonly boardTaskId?: string;
  readonly approval?: "tool" | "input" | "goal";
}

type AttentionThread = Pick<EnvironmentThreadShell,
  "id" | "environmentId" | "title" | "hasPendingApprovals" | "hasPendingUserInput" | "archivedAt" | "updatedAt"
  | "deletedAt">;

export function homeAttention(
  items: ReadonlyArray<NeedsYouItem>,
  environmentId: EnvironmentId | null,
  runs: ReadonlyArray<TaskRun>,
  threads: ReadonlyArray<AttentionThread>,
  goals: ReadonlyArray<Goal>,
): ReadonlyArray<HomeAttentionItem> {
  const byTask = latestRunByTask(runs);
  const latestRunIds = new Map(runs.toReversed().map((run) => [run.threadId, run.id]));
  const openThreads = threads.filter((thread) => !thread.archivedAt && !thread.deletedAt);
  const pending = openThreads
    .filter((thread) => thread.hasPendingApprovals || thread.hasPendingUserInput)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const pendingByScope = new Map(pending.map((thread) => [JSON.stringify([thread.environmentId, thread.id]), thread]));
  const covered = new Set<AttentionThread>();
  const goalByTask = new Map(goals.filter(goalDecision).map((goal) => [goal.goalTaskId, goal]));
  const rows: HomeAttentionItem[] = items.map((item) => {
    if (!environmentId || item.kind === "reply" || goalByTask.has(item.id)) return item;
    const run = byTask.get(item.id);
    if (!run) return item;
    const waiting = latestRunIds.get(run.threadId) === run.id
      ? pendingByScope.get(JSON.stringify([environmentId, run.threadId])) : undefined;
    if (waiting) covered.add(waiting);
    return {
      ...item,
      target: { environmentId, threadId: run.threadId },
      run,
      boardTaskId: item.id,
      ...(waiting ? {
        approval: waiting.hasPendingApprovals ? "tool" : "input",
        detail: waiting.hasPendingApprovals ? "The run is waiting for tool approval." : "The run needs your answer.",
      } as const : {}),
    };
  });
  if (environmentId) {
    for (const goal of goalByTask.values()) {
      const shell = threads.find((thread) => thread.environmentId === environmentId && thread.id === goal.managerThreadId);
      const existing = rows.findIndex((item) => item.kind !== "reply" && item.id === goal.goalTaskId);
      const boardRow = existing === -1 ? undefined : rows[existing];
      const row: HomeAttentionItem = {
        id: goal.goalTaskId,
        kind: "approval",
        title: boardRow?.title ?? shell?.title ?? "Goal split",
        detail: goalDecision(goal),
        ageLabel: boardRow?.ageLabel ?? "",
        target: { environmentId, threadId: goal.managerThreadId },
        boardTaskId: goal.goalTaskId,
        approval: "goal",
      };
      if (existing === -1) rows.push(row);
      else rows[existing] = row;
    }
  }
  const chatRows = pending.filter((thread) => !covered.has(thread)).map((thread): HomeAttentionItem => ({
    id: JSON.stringify([thread.environmentId, thread.id]),
    kind: "approval",
    title: thread.title,
    detail: thread.hasPendingApprovals ? "The chat is waiting for tool approval." : "The chat needs your answer.",
    ageLabel: "",
    target: { environmentId: thread.environmentId, threadId: thread.id },
    approval: thread.hasPendingApprovals ? "tool" : "input",
  }));
  return [...chatRows, ...rows];
}

// Keep the same order in the spoken briefing and on screen. Group by stable
// machine/project and goal identities, even when display names are identical.
export function groupAttention(
  items: readonly HomeAttentionItem[],
  threads: readonly Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId" | "title">[],
  projects: readonly { environmentId: string; id: string; title: string }[],
  goals: readonly Goal[],
  primary: EnvironmentId | null,
): HomeAttentionItem[] {
  const groups = new Map<string, HomeAttentionItem[]>();
  for (const item of items) {
    const target = item.target;
    const thread = target && threads.find(row => row.environmentId === target.environmentId && row.id === target.threadId);
    const projectId = item.run?.projectId ?? thread?.projectId;
    const project = target && projects.find(row => row.environmentId === target.environmentId && row.id === projectId);
    const goal = primary && target?.environmentId === primary && goals.find(row =>
      row.managerThreadId === target.threadId || row.goalTaskId === item.id ||
      row.portions.some(portion => portion.startedTaskId === item.id));
    const manager = goal && threads.find(row => row.environmentId === primary && row.id === goal.managerThreadId);
    const label = [project?.title, manager && manager.title].filter(Boolean).join(" · ");
    const key = JSON.stringify([target?.environmentId, projectId, goal && goal.goalTaskId, label ? null : item.id]);
    const group = groups.get(key) ?? [];
    group.push(label ? { ...item, group: label, groupStart: group.length === 0 } : item);
    groups.set(key, group);
  }
  return [...groups.values()].flat();
}
