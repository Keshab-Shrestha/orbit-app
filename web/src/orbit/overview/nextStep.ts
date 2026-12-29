import { botRetrying, decisionTextFor, recoveryGroup, incidentTitle } from "@orbit/shared/goalProgress";
import type { EnvironmentId, Goal, TaskRun } from "@orbit/contracts";
import type { HomeAttentionItem } from "./homeAttention";
import { managedFailures, type ExtraAttention } from "../inbox/inboxModel";
import { latestRunByTask } from "../helpers/taskRunLane";

export function includeRecovery(
  items: readonly HomeAttentionItem[],
  goals: readonly Goal[],
  runs: readonly TaskRun[],
  environmentId: EnvironmentId | null,
): readonly HomeAttentionItem[] {
  if (!environmentId) return items;
  const byTask = latestRunByTask(runs);
  const handled = managedFailures(goals);
  const rest = items.filter(
    (row) =>
      row.kind !== "failed" ||
      row.approval ||
      (row.target && row.target.environmentId !== environmentId) ||
      !handled.has(row.boardTaskId ?? row.id),
  );
  const blocked: HomeAttentionItem[] = [];
  for (const goal of goals) {
    if (goal.status !== "approved") continue;
    const related = new Map<string, HomeAttentionItem[]>();
    for (const [index, part] of goal.portions.entries()) {
      if (part.dispatchState !== "needs_attention" || part.execution?.paused || botRetrying(part)) continue;
      const run = part.startedTaskId ? byTask.get(part.startedTaskId) : undefined;
      const id = part.startedTaskId ?? part.assignmentId ?? goal.goalTaskId + "-" + index;
      const existing = rest.findIndex(
        (row) =>
          row.kind !== "reply" &&
          (!row.target || row.target.environmentId === environmentId) &&
          (row.id === id || (run && row.target?.threadId === run.threadId)),
      );
      const previous = existing >= 0 ? rest.splice(existing, 1)[0] : undefined;
      const threadId =
        run?.threadId ?? (goal.managerThreadId !== "pending" ? goal.managerThreadId : undefined);
      const row: HomeAttentionItem = {
        id,
        kind: "failed",
        title: part.title,
        ageLabel: "",
        ...(threadId ? { target: { environmentId, threadId } } : { id: goal.goalTaskId }),
        ...previous,
        ...(run ? { run, target: { environmentId, threadId: run.threadId } } : {}),
        recovery: true,
        detail:
          part.agentName +
          " · " +
          decisionTextFor(part) +
          (previous?.approval ? " " + previous.detail : ""),
      };
      const shared = !row.approval && row.kind === "failed" ? recoveryGroup(part) : null;
      if (!shared) blocked.push(row);
      else {
        const group = related.get(shared) ?? [];
        group.push(row);
        related.set(shared, group);
      }
    }
    for (const [detail, group] of related) {
      if (group.length === 1 || goal.managerThreadId === "pending") blocked.push(...group);
      else
        blocked.push({
          id: goal.goalTaskId,
          kind: "failed",
          title: incidentTitle(detail,group.length),
          target: { threadId: goal.managerThreadId, environmentId },
          detail,
          ageLabel: "",
          recovery: true,
          related: group,
        });
    }
  }
  return [...blocked, ...rest];
}

// Recommend one action without taking it. The same choice drives the card and speech.
export function nextStep(
  items: readonly HomeAttentionItem[],
  extra: readonly ExtraAttention[],
  alerts: readonly string[],
) {
  const item =
    items.find((row) => row.recovery) ??
    items.find((row) => row.approval) ??
    items.find((row) => row.kind === "failed");
  if (item)
    return {
      title: item.title,
      reason: item.detail,
      action: item.recovery
        ? "Review recovery"
        : item.kind === "failed"
          ? "Inspect failure"
          : "Review decision",
      item,
    };
  if (alerts[0])
    return { title: "Check worker health", reason: alerts[0], action: "Open processes" };
  const first = items[0];
  if (first) return { title: first.title, reason: first.detail, action: "Review", item: first };
  const other = extra[0];
  if (other)
    return { title: other.title, reason: other.detail, action: other.action, extra: other };
  return null;
}
