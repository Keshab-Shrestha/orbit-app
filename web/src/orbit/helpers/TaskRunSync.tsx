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
  const writes = useRef(new Map<string, { key: string; timer?: number }>());
  useEffect(() => () => {
    for (const write of writes.current.values()) window.clearTimeout(write.timer);
    writes.current.clear();
  }, []);
  const finishedByTask = useRef(new Map<string, string>());

  useEffect(() => {
    if (!ready) return;
    if (baseline.current === null) baseline.current = new Set([...byTask.values()].map((info) => info.run.id));
    const known = baseline.current;
    for (const [id, write] of writes.current) {
      const info = byTask.get(id);
      if (!info || !info.lane || !write.key.startsWith(info.run.id + ":")) {
        window.clearTimeout(write.timer);
        writes.current.delete(id);
      }
    }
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
      const lane = returned ? "done" : info.lane;
      const key = `${info.run.id}:${lane}`;
      const previous = lastKey.current.get(taskId);
      const active = writes.current.get(taskId);
      if (active?.key === key) continue;
      if (active) {
        window.clearTimeout(active.timer);
        writes.current.delete(taskId);
      }
      const remember = () => {
        lastKey.current.set(taskId, key);
        if (info.view.tone === "success") finishedByTask.current.set(taskId, info.run.id);
        else finishedByTask.current.delete(taskId);
      };
      if (previous === key || (previous === undefined && known.has(info.run.id))) {
        remember();
        continue;
      }
      const startedAt = Date.parse(info.run.startedAt ?? "");
      const write: { key: string; timer?: number } = { key };
      writes.current.set(taskId, write);
      const current = () => writes.current.get(taskId) === write;
      const move = async (retry = false) => {
        try {
          if (Number.isFinite(startedAt)) await api.helpers.moveTaskFromRun(taskId, lane, startedAt);
          else await api.helpers.moveTaskFromRun(taskId, lane);
          if (current()) remember();
        } catch (cause) {
          if (!current()) return;
          toastManager.add({
            type: "error",
            title: "Could not update the Board task",
            description: cause instanceof Error ? cause.message : String(cause),
          });
          if (!retry && api.tasks && Number.isFinite(startedAt)) {
            const before = await api.tasks.get(taskId).catch(() => null);
            if (!current()) return;
            if (before && before.state !== "held" && before.state !== "done" && before.state !== "queued") {
              write.timer = window.setTimeout(async () => {
                const after = await api.tasks.get(taskId).catch(() => null);
                if (!current()) return;
                if (after && after.updatedAt === before.updatedAt && after.state === before.state) {
                  await move(true);
                } else {
                  if (after) remember();
                  writes.current.delete(taskId);
                }
              }, 1500);
              return;
            }
          }
        }
        if (current()) writes.current.delete(taskId);
      };
      void move();
    }
  }, [api, ready, byTask, goals]);

  return null;
}
