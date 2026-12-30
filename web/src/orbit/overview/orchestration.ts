import { isChatTask } from "../inbox/inboxModel";
import { processPriority } from "../helpers/processPriority";
import type { Goal, TaskRun } from "@orbit/contracts";
import type { Agent, Task } from "../api";
import type { TaskRunInfo } from "../helpers/useTaskRunViews";
import type { OrbitStatusTone } from "../ui";

export interface Assignment {
  id: string;
  parent: string | null;
  agent: string;
  title: string;
  label: string;
  tone: OrbitStatusTone;
  thread?: string | undefined;
  task?: string | undefined;
  run?: string | undefined;
  active: boolean;
  updated: string;
  children: Assignment[];
}

export function assignments(
  tasks: readonly Task[],
  agents: readonly Agent[],
  goals: readonly Goal[],
  runs: readonly TaskRun[],
  views: ReadonlyMap<string, TaskRunInfo>,
  project: string,
  filter: "all" | "running" | "waiting" | "failed",
) {
  const names = new Map(agents.map((a) => [a.id, a.name]));
  const rows = new Map<string, Assignment>();
  const latest = new Map(
    runs.filter((r) => views.get(r.taskId)?.run.id === r.id).map((r) => [r.taskId, r]),
  );
  const managers = new Map(goals.map((g) => [g.goalTaskId, g]));
  const parents = new Map<string, string>();
  for (const goal of goals)
    for (const portion of goal.portions)
      if (portion.startedTaskId) parents.set(portion.startedTaskId, goal.goalTaskId);
  const knownParents = new Set(tasks.map((t) => t.parentId));
  for (const task of tasks) {
    const info = views.get(task.id);
    const run = latest.get(task.id);
    const goal = managers.get(task.id);
    const agent = run?.agentId ?? goal?.managerAgentId ?? task.agentId;
    const parent = parents.get(task.id) ?? task.parentId;
    if (project && (run?.projectId ?? latest.get(parent ?? "")?.projectId) !== project) continue;
    if (!info && !goal && !parent && task.state === "done" && !knownParents.has(task.id)) continue;
    const review = task.state === "needs-you" && !isChatTask(task);
    rows.set(task.id, {
      id: task.id,
      task: task.id,
      run: info?.run.id,
      parent,
      agent: agent ? (names.get(agent) ?? (agent.startsWith("bot:") ? "Project bot" : "Agent")) : "Unassigned",
      title: task.title,
      label: review && info?.view.label === "Done" ? "Finished, needs your approval" : info?.view.label ?? (review ? "Needs your approval" : task.state === "needs-you" ? "Chat" : task.state),
      tone:
        info?.view.tone ??
        (task.state === "failed"
          ? "danger"
          : review
            ? "warn"
            : task.state === "running"
              ? "live"
              : "idle"),
      thread: info?.run.threadId ?? goal?.managerThreadId,
      active: info?.view.active ?? task.state === "running",
      updated: run?.startedAt ?? task.updatedAt,
      children: [],
    });
  }
  for (const [id, info] of views) {
    if (rows.has(id)) continue;
    const run = latest.get(id);
    if (project && run?.projectId !== project) continue;
    rows.set(id, {
      id,
      parent: parents.get(id) ?? null,
      agent: names.get(run?.agentId ?? "") ?? "Agent",
      title: run?.history?.title || id,
      ...info.view,
      run: info.run.id,
      thread: info.run.threadId,
      updated: info.run.startedAt ?? "",
      children: [],
    });
  }
  for (const goal of goals) {
    if (!rows.has(goal.goalTaskId) || goal.status === "stopped") continue;
    goal.portions.forEach((p, i) => {
      if (p.startedTaskId) return;
      const id = goal.goalTaskId + "#" + i;
      rows.set(id, {
        id,
        parent: goal.goalTaskId,
        agent: p.agentName,
        title: p.title,
        label: p.dispatchState?.replaceAll("_", " ") ?? "Planned",
        tone: p.dispatchState === "needs_attention" ? "warn" : "idle",
        active: false,
        updated: goal.updatedAt,
        children: [],
        thread: goal.managerThreadId,
      });
    });
  }
  const roots = new Set<Assignment>();
  const active = [...rows.values()].filter((n) => n.active || n.tone === "warn");
  const rank = (n: Assignment) =>
    processPriority({ input: n.tone === "warn", active: n.active, failed: n.tone === "danger" });
  const failed = [...rows.values()].filter((n) => n.tone === "danger");
  const selected =
    filter === "failed"
      ? failed
      : active
          .filter((n) => filter === "all" || n.tone === (filter === "waiting" ? "warn" : "live"))
          .sort((a, b) => rank(a) - rank(b));
  const latestRow = [...rows.values()].sort(
    (a, b) => Date.parse(b.updated) - Date.parse(a.updated),
  );
  const fallback = latestRow.find((n) => latest.has(n.id)) ?? latestRow[0];
  const idle = selected.length === 0 && filter === "all";
  const path = new Set<string>();
  for (const start of idle && fallback ? [fallback] : selected) {
    let node = start;
    const seen = new Set([node.id]);
    while (node.parent && !seen.has(node.parent)) {
      const parent = rows.get(node.parent);
      if (!parent) break;
      seen.add(parent.id);
      node = parent;
    }
    for (const id of seen) path.add(id);
    roots.add(node);
  }
  for (const row of rows.values())
    if (row.parent && !roots.has(row) && (filter === "all" || path.has(row.id)))
      rows.get(row.parent)?.children.push(row);
  const nodes: Assignment[] = [];
  function visit(n: Assignment) {
    nodes.push(n);
    n.children.forEach(visit);
  }
  roots.forEach(visit);
  return { roots: [...roots], nodes, active, failed, idle };
}
