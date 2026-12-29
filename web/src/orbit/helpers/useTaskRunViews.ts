import {useWorkSync} from "./workSync";
import type { EnvironmentId, ThreadId } from "@orbit/contracts";
import { useEffect, useMemo, useState } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useAllEnvironmentShellsBootstrapped, useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { threadFamilies } from "../../state/threads";
import type { TaskRunLane } from "../api";
import { runView, type RunView } from "./taskRun";
import { laneFor, latestRunByTask } from "./taskRunLane";

// ADR-079. The latest run of each Board task, with the words and the lane for the state of its thread.

export interface TaskRunInfo {
  readonly runtimeId?: string;
  readonly run: { readonly id: string; readonly taskId: string; readonly threadId: string; readonly startedAt?: string | undefined };
  readonly view: RunView;
  /** The lane the task should be in, or null while the thread is not loaded. */
  readonly lane: TaskRunLane | null;
  /** The last visible answer of the agent in the thread, or null. The workflow runner hands it to the next step (ADR-080). */
  readonly text: string | null;
}

export interface TaskRunViews {
  /** True once the list of runs has loaded. */
  readonly ready: boolean;
  readonly byTask: ReadonlyMap<string, TaskRunInfo>;
}

/** The parts of a thread shell a run view reads. */
export interface RunShell {
  readonly environmentId: string;
  readonly id: string;
  readonly source: { readonly status: string; readonly latestRunId?: string | null | undefined; readonly latestVisibleMessage?: { readonly role: string; readonly text: string } | null | undefined };
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
}

interface RunRow {
  readonly id: string;
  readonly taskId: string;
  readonly threadId: string;
  readonly startedAt?: string | undefined;
}

const EMPTY: ReadonlyMap<string, TaskRunInfo> = new Map();
const NO_THREADS = "[]";

/**
 * The view of the latest run of each task, and the threads of those runs that the shell rows do not hold.
 * The shell leaves out idle sub-agent threads (a delegated `agent run`, ADR-125) and older settled threads.
 */
export function taskRunViews(
  runs: ReadonlyArray<RunRow>,
  shells: ReadonlyArray<RunShell>,
  environmentId: string,
): { readonly byTask: ReadonlyMap<string, TaskRunInfo>; readonly missingThreadIds: ReadonlyArray<string> } {
  const shellById = new Map(shells.filter((shell) => shell.environmentId === environmentId).map((shell) => [String(shell.id), shell]));
  const latestByThread = new Map<string, RunRow>();
  for (const run of runs) {
    if (!latestByThread.has(run.threadId)) latestByThread.set(run.threadId, run);
  }
  const byTask = new Map<string, TaskRunInfo>();
  const missingThreadIds: string[] = [];
  for (const [taskId, run] of latestRunByTask(runs)) {
    const shell = shellById.get(String(run.threadId));
    if (shell === undefined) missingThreadIds.push(String(run.threadId));
    // A later Board run can reuse the same chat. Its live state must not move or
    // replace the report of a task that used the chat earlier.
    const latestInChat = latestByThread.get(run.threadId)?.id === run.id;
    const view: RunView = latestInChat
      ? runView(shell?.source.status, shell !== undefined && (shell.hasPendingApprovals || shell.hasPendingUserInput))
      : { label: "Earlier run", tone: "idle", active: false };
    const last = latestInChat ? shell?.source.latestVisibleMessage : undefined;
    const text = last && last.role === "assistant" ? last.text : null;
    const runtimeId = latestInChat && !shell?.hasPendingApprovals && !shell?.hasPendingUserInput
      ? shell?.source.latestRunId : null;
    byTask.set(taskId, { run: { id: String(run.id), taskId, threadId: String(run.threadId), ...(run.startedAt ? { startedAt: run.startedAt } : {}) }, view, lane: latestInChat ? laneFor(view) : null, text, ...(runtimeId ? { runtimeId } : {}) });
  }
  return { byTask, missingThreadIds };
}

/**
 * The run threads to read on demand, as a sorted JSON list. A thread stays in the list while it is the thread of a latest run,
 * also after its read brought it into the shell rows: else the release of the read would drop it again.
 */
export function fallbackThreadsKey(previousKey: string, missingThreadIds: ReadonlyArray<string>, runThreadIds: ReadonlySet<string>): string {
  const previous = (JSON.parse(previousKey) as ReadonlyArray<string>).filter((id) => runThreadIds.has(id));
  return JSON.stringify([...new Set([...previous, ...missingThreadIds])].toSorted());
}

/** Reads the thread family of each run thread the shell does not hold, so its state shows after a reload (ADR-125). */
export function useRunThreadFallback(
  environmentId: EnvironmentId | null,
  bootstrapped: boolean,
  missingThreadIds: ReadonlyArray<string>,
  runThreadIds: ReadonlySet<string>,
) {
  // Before the first snapshot every run looks missing, so nothing is read then.
  const [mountedKey, setMountedKey] = useState(NO_THREADS);
  const nextKey = bootstrapped && environmentId !== null ? fallbackThreadsKey(mountedKey, missingThreadIds, runThreadIds) : NO_THREADS;
  if (nextKey !== mountedKey) setMountedKey(nextKey);
  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- holds the families of run threads the shell leaves out in the thread family registry while a run shows them
  useEffect(() => {
    if (environmentId === null || mountedKey === NO_THREADS) return;
    const releases = (JSON.parse(mountedKey) as ReadonlyArray<string>).map((threadId) =>
      threadFamilies.mount(appAtomRegistry, environmentId, threadId as ThreadId),
    );
    return () => {
      for (const release of releases) release();
    };
  }, [environmentId, mountedKey]);
}

export function useTaskRunViews(): TaskRunViews {
  const environmentId = usePrimaryEnvironmentId();
  const runs = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.taskRuns({ environmentId, input: { latestByTaskAndThread: true } }),
  );
  const shells = useThreadShells(environmentId !== null);
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const list = runs.data?.runs;
  const views = useMemo(() => {
    if (list === undefined || environmentId === null) return null;
    return taskRunViews(list, shells, environmentId);
  }, [environmentId, list, shells]);
  useWorkSync(environmentId, !!views && ([...views.byTask.values()].some(r => r.view.active) ||
    !!list?.some(run => run.inbox?.kind === "recovering" && views.byTask.get(run.taskId)?.run.id === run.id)));
  const runThreadIds = useMemo(
    () => new Set(views === null ? [] : [...views.byTask.values()].map((info) => info.run.threadId)),
    [views],
  );
  useRunThreadFallback(environmentId, bootstrapped, views?.missingThreadIds ?? [], runThreadIds);
  return useMemo(() => (views === null ? { ready: false, byTask: EMPTY } : { ready: true, byTask: views.byTask }), [views]);
}
