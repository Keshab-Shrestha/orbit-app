import type { Task } from "../api";
import type { TaskRunInfo } from "../helpers/useTaskRunViews";
import type { RunView } from "../helpers/taskRun";
import { nextRun, parseSchedule } from "../automations/schedule";
import { nextGraphAdvance, type GraphStep, type GraphStepStatus } from "./workflowGraph";

// ADR-080. The pure rules of the workflow runner. A run is a set of Board tasks, one for each step. The labels of a task
// hold the progress, so the runner keeps no state of its own and a reload loses nothing.

const WORKFLOW = "wf:";
const RUN = "wfrun:";
const STEP = "wfstep:";

/** The three labels of the task of one step. Each is at most 40 characters (a workflow id has 36 characters). */
export function stepLabels(workflowId: string, runKey: string, step: number): string[] {
  return [`${WORKFLOW}${workflowId}`, `${RUN}${runKey}`, `${STEP}${step}`];
}

export interface StepRef {
  readonly workflowId: string;
  readonly runKey: string;
  /** 1 for the first step. */
  readonly step: number;
}

export function parseStepLabels(labels: ReadonlyArray<string>): StepRef | null {
  const find = (prefix: string) => labels.find((label) => label.startsWith(prefix))?.slice(prefix.length);
  const workflowId = find(WORKFLOW);
  const runKey = find(RUN);
  const step = Number(find(STEP));
  if (!workflowId || !runKey || !Number.isInteger(step) || step < 1) return null;
  return { workflowId, runKey, step };
}

export interface RunTask {
  readonly id: string;
  readonly labels: ReadonlyArray<string>;
}

export interface WorkflowRunGroup<T extends RunTask> {
  readonly workflowId: string;
  readonly runKey: string;
  readonly steps: Map<number, T>;
}

/** The tasks of every workflow run, grouped by run. Tasks that are not steps are left out. */
export function groupRuns<T extends RunTask>(tasks: ReadonlyArray<T>): Map<string, WorkflowRunGroup<T>> {
  const groups = new Map<string, WorkflowRunGroup<T>>();
  for (const task of tasks) {
    const ref = parseStepLabels(task.labels);
    if (ref === null) continue;
    const group = groups.get(ref.runKey) ?? { workflowId: ref.workflowId, runKey: ref.runKey, steps: new Map<number, T>() };
    group.steps.set(ref.step, task);
    groups.set(ref.runKey, group);
  }
  return groups;
}

export type StepStatus = "active" | "done" | "stopped";

/** The status of a step from the state of the thread of its run. */
export function stepStatus(view: RunView): StepStatus {
  if (view.active || view.label === "Thread not loaded") return "active";
  return view.label === "Done" ? "done" : "stopped";
}

export interface StepState {
  readonly taskId: string;
  /** False when the task exists but no run was started for it. */
  readonly hasRun: boolean;
  readonly status: StepStatus;
}

/** The state of each step of a run, from its tasks and the runs of those tasks. */
export function stepStates(group: { readonly steps: ReadonlyMap<number, Task> }, byTask: ReadonlyMap<string, TaskRunInfo>): Map<number, StepState> {
  const steps = new Map<number, StepState>();
  for (const [step, task] of group.steps) {
    const info = byTask.get(task.id);
    steps.set(step, { taskId: task.id, hasRun: info !== undefined, status: info ? stepStatus(info.view) : task.state === "failed" ? "stopped" : task.state === "done" ? "done" : "active" });
  }
  return steps;
}

export type Advance =
  | { readonly kind: "start-task"; readonly step: number }
  | { readonly kind: "start-run"; readonly step: number; readonly taskId: string }
  | { readonly kind: "wait" }
  | { readonly kind: "stop"; readonly step: number }
  | { readonly kind: "complete" };

/**
 * What the runner does next for one run. A step starts only when every step before it finished well.
 * A step that failed or was stopped halts the run: it never goes on by itself.
 */
export function nextAdvance(stepCount: number, steps: ReadonlyMap<number, StepState>): Advance {
  for (let step = 1; step <= stepCount; step += 1) {
    const state = steps.get(step);
    if (state === undefined) return { kind: "start-task", step };
    if (state.status === "stopped") return { kind: "stop", step };
    if (state.status === "done") continue;
    if (!state.hasRun) return { kind: "start-run", step, taskId: state.taskId };
    return { kind: "wait" };
  }
  return { kind: "complete" };
}

/** True while some run of a workflow still works: a step is active, or the run has more steps to start. */
export function isRunOpen(stepCount: number, steps: ReadonlyMap<number, StepState>): boolean {
  const advance = nextAdvance(stepCount, steps);
  return advance.kind !== "stop" && advance.kind !== "complete";
}

export interface RunActions {
  /** Steps (1 for the first) whose task exists but has no run yet. Their runs start now. */
  readonly startRuns: ReadonlyArray<{ readonly step: number; readonly taskId: string }>;
  /** Steps (1 for the first) whose task is made now: every step that is ready and has no task. Steps with no path between them start together. */
  readonly startTasks: ReadonlyArray<number>;
  /** The first step that failed or was stopped, or null. The run starts nothing new then (ADR-080). */
  readonly stopped: number | null;
  /** True while something still works or can start. A new run of the same workflow is refused then. */
  readonly open: boolean;
}

/**
 * What the runner does next for one run of a workflow (ADR-114). `steps` are the steps of the workflow in order, and `states` holds the
 * task of each step that has one. A line of steps gives the same result as `nextAdvance`: one step at a time.
 */
export function nextRunActions(steps: ReadonlyArray<GraphStep>, states: ReadonlyMap<number, StepState>): RunActions {
  const startRuns: Array<{ step: number; taskId: string }> = [];
  const status = new Map<string, GraphStepStatus>();
  let working = false;
  steps.forEach((step, index) => {
    const state = states.get(index + 1);
    if (state === undefined) return;
    if (!state.hasRun && state.status === "active") {
      startRuns.push({ step: index + 1, taskId: state.taskId });
      status.set(step.id, "active");
      working = true;
      return;
    }
    status.set(step.id, state.status);
    if (state.status === "active") working = true;
  });
  const advance = nextGraphAdvance(steps, status);
  const positionOf = (id: string) => steps.findIndex((step) => step.id === id) + 1;
  return {
    startRuns,
    startTasks: advance.kind === "start" ? advance.ids.map(positionOf) : [],
    stopped: advance.kind === "stop" ? positionOf(advance.id) : null,
    open: working || advance.kind === "start" || advance.kind === "wait",
  };
}

export { joinedStepDetail, stepDetail } from "@orbit/shared/workflowStepDetail";

/** True when a workflow with a schedule trigger is due: its next time after `lastCheckedMs` came, and not longer ago than `graceMs`. */
export function isDue(every: string, lastCheckedMs: number, nowMs: number, graceMs: number): boolean {
  const next = nextRun(parseSchedule(every), new Date(lastCheckedMs));
  if (next === null) return false;
  const at = next.getTime();
  return at <= nowMs && nowMs - at <= graceMs;
}
