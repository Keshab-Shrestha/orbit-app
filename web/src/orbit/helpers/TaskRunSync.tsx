import { useEffect, useRef } from "react";

import { toastManager } from "../../components/ui/toast";
import { useOrbitApi } from "../api";
import { useTaskRunViews } from "./useTaskRunViews";
import { useGoals } from "./useGoals";

/**
 * ADR-079. Moves a Board task to the lane that matches the thread of its latest run. It renders nothing.
 * A run that was already there when the window opened is only remembered: the owner may have moved its task by hand.
 * A new run, and every later change of a thread, move the task.
 */
export function TaskRunSync() {
  const api = useOrbitApi();
  const { ready, byTask } = useTaskRunViews();
  const { goals } = useGoals();
  const baseline = useRef<Set<string> | null>(null);
  const lastKey = useRef(new Map<string, string>());
  const finishedByTask = useRef(new Map<string, string>());

  useEffect(() => {
    if (!ready) return;
    if (baseline.current === null) baseline.current = new Set([...byTask.values()].map((info) => info.run.id));
    const known = baseline.current;
    const delivered = new Map<string, string>();
    for (const goal of goals) {
      if (goal.status !== "approved") continue;
      for (const part of goal.portions) {
        if (part.dispatchState === "completed" && part.notified && part.result?.trim() && part.startedTaskId && part.lastRunId) {
          delivered.set(part.startedTaskId, part.lastRunId);
        }
      }
    }
    for (const [taskId, info] of byTask) {
      // The sidecar owns workflow step lanes, including before any window opens.
      if (info.lane === null || info.run.id.startsWith("workflow-step:")) continue;
      // A follow-up can wake a chat before its new task-run row reaches the UI.
      // Only a new run of this task may move it again after it finishes.
      const returned = info.view.label === "Done" && !!info.runtimeId && delivered.get(taskId) === info.runtimeId;
      if (finishedByTask.current.get(taskId) === info.run.id && !returned) continue;
      if (info.view.tone === "success") finishedByTask.current.set(taskId, info.run.id);
      else finishedByTask.current.delete(taskId);
      const lane = returned ? "done" : info.lane;
      const key = `${info.run.id}:${lane}`;
      const previous = lastKey.current.get(taskId);
      lastKey.current.set(taskId, key);
      const isNewRun = !known.has(info.run.id);
      if (previous === key || (previous === undefined && !isNewRun)) continue;
      const startedAt = info.run.startedAt ? Date.parse(info.run.startedAt) : Number.NaN;
      const move = Number.isFinite(startedAt)
        ? api.helpers.moveTaskFromRun(taskId, lane, startedAt)
        : api.helpers.moveTaskFromRun(taskId, lane);
      void move.catch((cause: unknown) => {
        toastManager.add({
          type: "error",
          title: "Could not update the Board task",
          description: cause instanceof Error ? cause.message : String(cause),
        });
      });
    }
  }, [api, ready, byTask, goals]);

  return null;
}
