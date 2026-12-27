// ADR-079. The Inbox holds what needs the owner. These are the pure rules and the counts.

import type {Goal} from "@orbit/contracts";

export function managedFailures(goals:readonly Goal[]){
 const handled=new Set<string>();
 for(const goal of goals){
   if(goal.status!=="approved"&&goal.status!=="stopped")continue;
   for(const part of goal.portions){
     for(const prior of part.previousAssignments??[])if(prior.startedTaskId)handled.add(prior.startedTaskId);
     if(part.startedTaskId&&(goal.status==="stopped"||part.execution&&(part.execution.paused||part.dispatchState==="running"||part.dispatchState==="queued"||part.dispatchState==="completed")))handled.add(part.startedTaskId);
   }
 }
 return handled;
}

export interface InboxTaskLike {
  readonly id: string;
  readonly state: string;
  readonly labels?: readonly string[];
}

export interface InboxScheduledLike {
  readonly id: string;
  readonly lastRunStatus: "never" | "running" | "succeeded" | "failed";
  /** ISO time of the last run, or null. */
  readonly lastRunAt: string | null;
}

/** Home adds decisions from chats and recovery. Count a board task only once,
 * even if more than one message or run references it. */
export function otherRequests(
  inbox: readonly InboxTaskLike[],
  visible: readonly {id:string}[],
  requests: readonly {id:string;boardTaskId?:string | null | undefined}[],
) {
  const ids = new Set(visible.map(row => row.id));
  for (const task of inbox) if (isInboxTask(task)) ids.add(task.id);
  return new Set(requests.map(row => row.boardTaskId ?? row.id).filter(id => !ids.has(id))).size;
}

export function isChatTask(task: InboxTaskLike) {
  return task.labels?.includes("from-chat") === true;
}

function isInboxTask(task: InboxTaskLike) {
  return (task.state === "needs-you" || task.state === "failed") && !isChatTask(task);
}

/** Tasks that wait for the owner, and tasks that failed. */
export function attentionTasks<T extends InboxTaskLike>(tasks: ReadonlyArray<T>): { readonly needsYou: T[]; readonly failed: T[] } {
  const items = tasks.filter(isInboxTask);
  return {
    needsYou: items.filter((task) => task.state === "needs-you"),
    failed: items.filter((task) => task.state === "failed"),
  };
}

/**
 * Scheduled tasks to show: every one whose last run failed, and every one that finished well after `seenAt`.
 * With no `seenAt` (the owner never opened the Inbox) a finished run counts as new.
 */
export function scheduledToShow<T extends InboxScheduledLike>(tasks: ReadonlyArray<T>, seenAt: string | null): T[] {
  return tasks.filter((task) => {
    if (task.lastRunStatus === "failed") return true;
    if (task.lastRunStatus !== "succeeded" || task.lastRunAt === null) return false;
    return seenAt === null || task.lastRunAt > seenAt;
  });
}

export interface InboxCounts {
  readonly needsYou: number;
  /**
   * ADR-176. Tasks that need you, failed tasks and reply drafts that wait. The same definition as the Home tile (`stats.needsYou`), so the
   * window title and the tile show one number. `work` is wider on purpose: it also counts scheduled results, goals and improvements.
   */
  readonly attention: number;
  readonly failed: number;
  readonly scheduled: number;
  readonly drafts: number;
  readonly proposals: number;
  /** Open memory suggestions (Memory page). */
  readonly memory: number;
  /** Hub skills that wait for review (Library, Skills, Pending). */
  readonly skills: number;
  /** Telegram chats that wait for Allow (Settings, Connections, Channels). */
  readonly telegram: number;
  /** Goals whose split waits for your OK (Work, Board, Goals). */
  readonly goals: number;
  /** Improvements that wait for the owner (Work, Inbox). */
  readonly improvements: number;
  /** What the Work icon and the Inbox tab show. The proposals are on the Artifacts icon. */
  readonly work: number;
}

export function inboxCounts(input: {
  readonly tasks: ReadonlyArray<InboxTaskLike>;
  readonly scheduled: ReadonlyArray<InboxScheduledLike>;
  readonly seenAt: string | null;
  readonly drafts: number;
  readonly proposals: number;
  readonly memory?: number;
  readonly skills?: number;
  readonly telegram?: number;
  readonly goals?: number;
  readonly improvements?: number;
}): InboxCounts {
  const { needsYou, failed } = attentionTasks(input.tasks);
  const scheduled = scheduledToShow(input.scheduled, input.seenAt).length;
  return {
    needsYou: needsYou.length,
    attention: needsYou.length + failed.length + input.drafts,
    failed: failed.length,
    scheduled,
    drafts: input.drafts,
    proposals: input.proposals,
    memory: input.memory ?? 0,
    skills: input.skills ?? 0,
    telegram: input.telegram ?? 0,
    goals: input.goals ?? 0,
    improvements: input.improvements ?? 0,
    work: needsYou.length + failed.length + scheduled + input.drafts + (input.goals ?? 0) + (input.improvements ?? 0),
  };
}

/** A count for a badge: nothing for zero, and "99+" above 99. */
export function badgeText(count: number): string | null {
  if (count <= 0) return null;
  return count > 99 ? "99+" : String(count);
}

export type ExtraAttentionKind = "improvements" | "memory" | "skills" | "telegram" | "goals";

export interface ExtraAttention {
  readonly kind: ExtraAttentionKind;
  readonly count: number;
  readonly title: string;
  readonly detail: string;
  readonly action: string;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The kinds that the server list of Home does not hold. One row each, only when the count is above zero. */
export function extraAttention(counts: Pick<InboxCounts, Exclude<ExtraAttentionKind, "improvements">> & { improvements?: number }): ExtraAttention[] {
  const rows: ExtraAttention[] = [
    {
      kind: "goals",
      count: counts.goals,
      title: `Splits waiting for your OK (${counts.goals})`,
      detail: `${plural(counts.goals, "goal waits", "goals wait")} for your OK on its split.`,
      action: "Open Goals",
    },
    {
      kind: "memory",
      count: counts.memory,
      title: `Memory suggestions (${counts.memory})`,
      detail: `${plural(counts.memory, "memory waits", "memories wait")} for your yes or no.`,
      action: "Open Memory",
    },
    {
      kind: "improvements",
      count: counts.improvements ?? 0,
      title: "Agent and skill changes (" + (counts.improvements ?? 0) + ")",
      detail: "Check the evidence and compare edits before applying shared changes.",
      action: "Review changes",
    },
    {
      kind: "skills",
      count: counts.skills,
      title: `Skills to review (${counts.skills})`,
      detail: `${plural(counts.skills, "skill waits", "skills wait")} for your review.`,
      action: "Open Library",
    },
    {
      kind: "telegram",
      count: counts.telegram,
      title: `Telegram chats (${counts.telegram})`,
      detail: `${plural(counts.telegram, "chat waits", "chats wait")} for Allow.`,
      action: "Open Channels",
    },
  ];
  return rows.filter((row) => row.count > 0);
}

/** The Inbox may say "Nothing needs you" only when the load finished and the lists are empty. Loading and error also give empty lists. */
export const isInboxEmpty = (status: "loading" | "ready" | "error", total: number): boolean => status === "ready" && total === 0;
