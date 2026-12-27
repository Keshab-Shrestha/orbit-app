import type { ThreadStructure } from "@orbit/client-runtime/state/models";
import type { Goal, MessageId, TaskRun } from "@orbit/contracts";

type Route = { name?: string; detail: string; team?: "coordinating" | "coordinated" };
const states = [
  "working",
  "needs attention",
  "queued",
  "waiting",
  "failed",
  "stopped",
  "completed",
] as const;
type State = (typeof states)[number];

function summary(values: Iterable<State>) {
  const counts = new Map<State, number>();
  for (const state of values) counts.set(state, (counts.get(state) ?? 0) + 1);
  const detail = states
    .filter((state) => counts.has(state))
    .map((state) => counts.get(state) + " " + state)
    .join(" · ");
  const settled = !states.slice(0, 4).some((state) => counts.has(state));
  return { detail, team: settled ? ("coordinated" as const) : ("coordinating" as const) };
}

function goalSummary(goal: Goal) {
  // Count each teammate once. A finished portion doesn't retire a busy teammate.
  const people = new Map<string, State>();
  for (const part of goal.portions) {
    const state = part.dispatchState;
    const next: State =
      state === "completed"
        ? "completed"
        : goal.status === "stopped"
          ? "stopped"
          : state === "running"
            ? "working"
            : state === "needs_attention"
              ? "needs attention"
              : (state ?? "waiting");
    const previous = people.get(part.agentId);
    if (!previous || states.indexOf(next) < states.indexOf(previous))
      people.set(part.agentId, next);
  }
  if (people.size) return summary(people.values());
  return {
    detail:
      goal.status === "stopped" ? "Stopped" : goal.status === "planning" ? "Planning" : "Waiting",
  };
}

export function messageRoutes(
  projection: Pick<ThreadStructure, "thread" | "runs" | "subagents">,
  tasks: readonly TaskRun[],
  goals: readonly Goal[],
) {
  const routes = new Map<MessageId, Route>();
  const children = new Map<string, State[]>();
  for (const child of projection.subagents) {
    if (!child.runId) continue;
    const group = children.get(child.runId) ?? [];
    const status = child.status;
    group.push(
      status === "running"
        ? "working"
        : status === "pending"
          ? "queued"
          : status === "interrupted" || status === "cancelled"
            ? "stopped"
            : status === "idle"
              ? "waiting"
              : status,
    );
    children.set(child.runId, group);
  }
  for (const run of projection.runs) {
    const group = children.get(run.id);
    if (group) {
      routes.set(run.userMessageId, summary(group));
    } else if (!run.delegatedTaskId && !routes.has(run.userMessageId)) {
      if (run.status === "completed") routes.set(run.userMessageId, { detail: "Handled directly" });
      if (run.status === "running") routes.set(run.userMessageId, { detail: "Handling directly" });
    }
  }

  // Retries can have different run IDs but still belong to one assignment.
  const assignments = new Map<MessageId, Map<string, TaskRun>>();
  for (const task of tasks) {
    if (task.originThreadId !== projection.thread.id || !task.originMessageId) continue;
    const group = assignments.get(task.originMessageId) ?? new Map<string, TaskRun>();
    group.set(task.taskId, task);
    assignments.set(task.originMessageId, group);
  }
  for (const [id, group] of assignments) {
    const goal = goals.find((g) => group.has(g.goalTaskId));
    const first = goal ? group.get(goal.goalTaskId) : group.values().next().value;
    const label = first?.routing;
    if (goal) {
      routes.set(id, { name: label?.name ?? "Manager", ...goalSummary(goal) });
    } else if (group.size > 1) {
      routes.set(id, { detail: group.size + " assignments" });
    } else if (label) {
      routes.set(id, {
        name: label.name,
        detail: [label.busyCopy ? "Original busy" : (label.department ?? "Delegated"),label.reason].filter(Boolean).join(" · "),
      });
    } else {
      routes.set(id, { detail: "Delegated" });
    }
  }
  return routes;
}
