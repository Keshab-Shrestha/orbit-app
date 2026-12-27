import { isAtomCommandInterrupted, squashAtomCommandFailure } from "@orbit/client-runtime/state/runtime";
import type { ProjectId } from "@orbit/contracts";
import { useEffect, useRef } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrbitApi, useOrbitQuery, type Agent, type OrbitApi, type Routine, type Task, type Workflow } from "../api";
import { pickRecall } from "../helpers/memoryRecall";
import { categoryOf, modelForTask } from "../helpers/taskCategory";
import { taskRunPrompt } from "../helpers/taskRun";
import { useTaskRunViews } from "../helpers/useTaskRunViews";
import { concurrentPairs, effectiveDependencies, parallelWriterPair } from "./workflowGraph";
import { dueReviewSlot, isWeeklyReview } from "./weeklyReview";
import { groupRuns, isDue, joinedStepDetail, nextRunActions, stepDetail, stepLabels, stepStates } from "./workflowRun";

// Legacy single-step routines keep their existing window lifecycle. Workflow graphs use the sidecar.

export const ROUTINE_RUN_EVENT = "orbit-routine-run";
export const ROUTINE_TICK_EVENT = "orbit-automation-tick";

export type RoutineLaunchResult =
  | { readonly ok: true; readonly taskId: string }
  | { readonly ok: false; readonly message: string };

interface RoutineRunRequest {
  readonly workflowId: string;
  readonly respond: (result: Promise<RoutineLaunchResult>) => void;
}

function launchError(message: string): RoutineLaunchResult {
  return { ok: false, message };
}

/** Resolve when the runner records the first step on the Board. */
export function requestRoutineRun(workflowId: string): Promise<RoutineLaunchResult> {
  let received: Promise<RoutineLaunchResult> | undefined;
  window.dispatchEvent(new CustomEvent<RoutineRunRequest>(ROUTINE_RUN_EVENT, {
    detail: { workflowId, respond: (result) => { received ??= result; } },
  }));
  return received ?? Promise.resolve(launchError("The workflow runner is unavailable."));
}

const TICK_MS = 30_000;
/** A schedule that came while Orbit was closed is skipped. One that came within this time of a tick still runs. */
const GRACE_MS = 5 * 60_000;

const load = (api: OrbitApi) =>
  Promise.all([api.tasks.list(), api.agents.list(), api.routines.list()]);

/** A routine is a workflow with one step: a schedule, an agent and a prompt. The runner treats both the same way. */
export function routineAsWorkflow(routine: Routine): Workflow | null {
  if (routine.agentId === null) return null;
  return {
    id: routine.id,
    name: routine.name,
    enabled: !routine.paused,
    trigger: { kind: "schedule", every: routine.schedule },
    steps: [{ id: "s1", agentId: routine.agentId, prompt: routine.prompt }],
    layout: {},
    lastRunAt: null,
  };
}

const randomKey = (): string => {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};

export function RoutineRunnerHost() {
  const api = useOrbitApi();
  const environmentId = usePrimaryEnvironmentId();
  const projects = useProjects();
  const startRun = useAtomCommand(serverEnvironment.startTaskRun, { label: "workflow step run" });
  const query = useOrbitQuery(["routines", "tasks", "agents"], load);
  const { ready, byTask } = useTaskRunViews();
  const categoryModels = useClientSettings((settings) => settings.categoryModels);
  const useMemoryInRuns = useClientSettings((settings) => settings.useMemoryInRuns);
  // Everything the timer and the async steps read. They always see the newest values.
  const latest = useRef({ api, startRun, query, ready, byTask, projects, environmentId, categoryModels, useMemoryInRuns });
  const advanceNow = useRef<() => void>(() => undefined);

  useEffect(() => {
    latest.current = { api, startRun, query, ready, byTask, projects, environmentId, categoryModels, useMemoryInRuns };
    advanceNow.current();
  });

  useEffect(() => {
    let busy = false;
    const attempted = new Set<string>();
    const launches = new Map<string, { runKey: string; expiresAt: number }>();
    let lastChecked = Date.now();

    const snapshot = () => {
      const now = latest.current;
      if (!now.ready || now.query.status !== "ready" || now.environmentId === null) return null;
      const [tasks, agents, routines] = now.query.data;
      const workflows = routines.flatMap((routine) => routineAsWorkflow(routine) ?? []);
      return { ...now, workflows, tasks, agents, routines, environmentId: now.environmentId };
    };

    const fail = async (taskId: string, text: string) => {
      const { api: client } = latest.current;
      await client.helpers.moveTaskFromRun(taskId, "failed").catch(() => undefined);
      await client.helpers.addNote(taskId, text).catch(() => undefined);
    };

    const findProject = (snap: NonNullable<ReturnType<typeof snapshot>>, projectId?: string | null) =>
      snap.projects.find((project) =>
        project.environmentId === snap.environmentId &&
        project.archivedAt == null &&
        (projectId ? project.id === projectId : project.defaultModelSelection !== null),
      );

    const projectProblem = (projectId?: string | null) => projectId
      ? "The workflow's selected project is unavailable or has no model. Update the workflow's project or set a default model."
      : "No project has a default model. Set a default model on a project before running the workflow.";

    const startStepRun = async (task: Task, agents: ReadonlyArray<Agent>, detailOverride?: string, projectIdOverride?: string | null, readOnly = false) => {
      const snap = snapshot();
      if (snap === null) return;
      const detail = detailOverride ?? task.detail;
      if (task.agentId === null) {
        await fail(task.id, "This task has no agent, so it could not start. Give it an agent, then press Run.");
        return;
      }
      const agent = agents.find((item) => item.id === task.agentId) ?? null;
      const categoryModel = modelForTask(task.labels, snap.categoryModels);
      const project = findProject(snap, projectIdOverride);
      if (!project || (!project.defaultModelSelection && !categoryModel)) {
        await fail(task.id, projectProblem(projectIdOverride));
        return;
      }
      // ADR-116: the owner's facts, ranked and cut to a budget, only when the setting is on. A step is the same as a task run here.
      const memory = snap.useMemoryInRuns ? pickRecall(await snap.api.memory.list().catch(() => []), `${task.title}\n${detail}`).block : "";
      const versions = await snap.api.helpers.soulVersions(task.agentId).catch(() => []);
      // The list is newest first, so the current soul is the first item.
      const soul = versions[0]?.text ?? null;
      const result = await snap.startRun({
        environmentId: snap.environmentId,
        input: {
          taskId: task.id,
          agentId: task.agentId,
          projectId: project.id as ProjectId,
          title: task.title,
          taskBrief: detail ?? "",
          taskKind: categoryOf(task.labels) ?? undefined,
          runtimeMode:"approval-required",
          prompt: taskRunPrompt({ agentName: agent?.name ?? null, soul, title: task.title, detail, memory }),
          // ADR-114: a step that runs together with another uses an agent that never edits files, so it shares the project folder.
          ...(readOnly ? { readOnly: true } : {}),
          // ADR-115: the model that the owner chose for the kind of this task, if any.
          ...(categoryModel === undefined ? {} : { modelSelection: categoryModel }),
        },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result as never)) {
        const cause = squashAtomCommandFailure(result as never);
        await fail(task.id, cause instanceof Error ? cause.message : String(cause));
      }
    };

    const startStepTask = async (
      workflow: Workflow,
      runKey: string,
      group: { readonly steps: ReadonlyMap<number, Task> } | null,
      step: number,
      agents: ReadonlyArray<Agent>,
      reviewSlot?: number,
    ) => {
      const snap = snapshot();
      const definition = workflow.steps[step - 1];
      if (snap === null || definition === undefined) throw new Error("The workflow step is unavailable.");
      // The steps this one waits for (ADR-114). In a line that is the step before it, as in ADR-080.
      const positionOf = (id: string) => workflow.steps.findIndex((item) => item.id === id) + 1;
      const waitedFor = (effectiveDependencies(workflow.steps).get(definition.id) ?? []).flatMap((id) => group?.steps.get(positionOf(id)) ?? []);
      const previous = waitedFor.map((task) => ({ title: task.title, text: snap.byTask.get(task.id)?.text ?? "" }));
      // The steps before finished well, and the owner does not need to review a middle step: they are done.
      for (const task of waitedFor) await snap.api.helpers.moveTaskFromRun(task.id, "done").catch(() => undefined);
      const created = await snap.api.tasks.create({
        title: `${workflow.name}: step ${step} of ${workflow.steps.length}`,
        detail: joinedStepDetail(definition.prompt, previous),
        agentId: definition.agentId,
        labels: [
          ...stepLabels(workflow.id, runKey, step),
          ...(reviewSlot === undefined ? [] : ["review-slot:" + reviewSlot]),
        ],
      });
      // Rule A of ADR-114 again, at run time: an agent may have got a folder grant since the workflow was saved.
      const hasFolders = new Map(agents.map((agent) => [agent.id, agent.folderGrants.length > 0] as const));
      const agentOf = new Map(workflow.steps.map((item) => [item.id, item.agentId] as const));
      const pair = parallelWriterPair(workflow.steps, (id) => hasFolders.get(agentOf.get(id) ?? "") === true);
      if (pair !== null) {
        await fail(
          created.id,
          `Steps ${positionOf(pair[0])} and ${positionOf(pair[1])} run at the same time, and one of them uses an agent with folder access. Change the agent, or make one wait for the other.`,
        );
      }
      return created;
    };

    const advance = async () => {
      const snap = snapshot();
      if (snap === null || busy) return;
      busy = true;
      for (const group of groupRuns(snap.tasks).values()) {
        if (launches.get(group.workflowId)?.runKey === group.runKey) launches.delete(group.workflowId);
        const workflow = snap.workflows.find((item) => item.id === group.workflowId);
        if (!workflow) continue;
        const actions = nextRunActions(workflow.steps, stepStates(group, snap.byTask));
        const together = new Set(concurrentPairs(workflow.steps).flat());
        for (const { step, taskId } of actions.startRuns) {
          const key = `${group.runKey}:${step}:run`;
          const task = group.steps.get(step);
          if (attempted.has(key) || task === undefined || task.id !== taskId) continue;
          attempted.add(key);
          const readOnly = together.has(workflow.steps[step - 1]?.id ?? "");
          await startStepRun(task, snap.agents, undefined, workflow.projectId, readOnly).catch((cause: unknown) =>
            fail(task.id, cause instanceof Error ? cause.message : "The workflow step could not start."),
          );
        }
        for (const step of actions.startTasks) {
          const key = `${group.runKey}:${step}:task`;
          if (attempted.has(key)) continue;
          attempted.add(key);
          await startStepTask(workflow, group.runKey, group, step, snap.agents).catch(() => undefined);
        }
      }
      busy = false;
    };

    const hasOpenRun = (workflow: Workflow, snap: NonNullable<ReturnType<typeof snapshot>>): boolean => {
      for (const group of groupRuns(snap.tasks).values()) {
        if (group.workflowId !== workflow.id) continue;
        if (nextRunActions(workflow.steps, stepStates(group, snap.byTask)).open) return true;
      }
      return false;
    };

    const begin = async (workflowId: string, reviewSlot?: number): Promise<RoutineLaunchResult> => {
      const snap = snapshot();
      if (!snap) return launchError("The workflow runner is still loading. Try again shortly.");
      const workflow = snap.workflows.find((item) => item.id === workflowId);
      if (!workflow) return launchError("The workflow is unavailable.");
      const project = findProject(snap, workflow.projectId);
      if (!project?.defaultModelSelection) return launchError(projectProblem(workflow.projectId));

      const reservation = launches.get(workflowId);
      if (reservation && Date.now() < reservation.expiresAt && !groupRuns(snap.tasks).has(reservation.runKey)) {
        return launchError("A run of this workflow is already being queued.");
      }
      if (hasOpenRun(workflow, snap)) return launchError("This workflow already has an open run.");

      const firstStep = nextRunActions(workflow.steps, new Map()).startTasks[0];
      if (firstStep === undefined) return launchError("The workflow has no runnable steps.");
      const runKey = randomKey();
      launches.set(workflowId, { runKey, expiresAt: Infinity });
      try {
        // Once the first step appears, the normal Board advance loop queues the other roots.
        const firstTask = await startStepTask(workflow, runKey, null, firstStep, snap.agents, reviewSlot);
        if (launches.get(workflowId)?.runKey === runKey) {
          launches.set(workflowId, { runKey, expiresAt: Date.now() + TICK_MS });
        }
        return { ok: true, taskId: firstTask.id };
      } catch (cause) {
        launches.delete(workflowId);
        return launchError(cause instanceof Error ? cause.message : "The workflow could not be queued.");
      }
    };

    const onRequest = (event: Event) => {
      const request = (event as CustomEvent<RoutineRunRequest>).detail;
      if (request && typeof request.workflowId === "string") {
        request.respond?.(begin(request.workflowId));
      }
    };
    let checkedStartup = false;
    const tick = () => {
      const now = Date.now();
      if (now < lastChecked) lastChecked = now;
      const snap = snapshot();
      if (snap !== null) {
        checkedStartup = true;
        for (const routine of snap.routines) {
          if (routine.paused || !routine.agentId) continue;
          if (routine.updatedAt && isWeeklyReview(routine)) {
            const slot = dueReviewSlot(routine, snap.tasks, now);
            if (slot !== null) void begin(routine.id, slot);
          } else if (isDue(routine.schedule, lastChecked, now, GRACE_MS)) {
            void begin(routine.id);
          }
        }
      }
      lastChecked = now;
      void advance();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") tick();
    };

    advanceNow.current = () => {
      if (!checkedStartup) tick();
      else void advance();
    };
    window.addEventListener(ROUTINE_RUN_EVENT, onRequest);
    window.addEventListener(ROUTINE_TICK_EVENT, tick);
    window.addEventListener("focus", tick);
    document.addEventListener("visibilitychange", onVisibility);
    const timer = window.setInterval(tick, TICK_MS);
    tick();
    return () => {
      advanceNow.current = () => undefined;
      window.removeEventListener(ROUTINE_RUN_EVENT, onRequest);
      window.removeEventListener(ROUTINE_TICK_EVENT, tick);
      window.removeEventListener("focus", tick);
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(timer);
    };
  }, []);

  return null;
}
