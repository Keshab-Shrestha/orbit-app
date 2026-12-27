import type { Id, Workflow, WorkflowStep, WorkflowTrigger } from "../api";
import { graphIssues, parallelWriterPair } from "../workflows/workflowGraph";
import { MAX_STEPS, NODE_GAP, NODE_W, TRIGGER_ID, defaultPosition, resolveLayout, type Point } from "./geometry";

export type TriggerKind = WorkflowTrigger["kind"];

/** What the edit drawer holds while the owner types. */
export interface Draft {
  readonly name: string;
  readonly kind: TriggerKind;
  readonly schedule: string;
  readonly eventName: string;
  readonly projectId?: string | null;
  readonly steps: ReadonlyArray<WorkflowStep>;
}

export interface DraftErrors {
  readonly name?: string;
  readonly schedule?: string;
  readonly eventName?: string;
  /** Step id to message. */
  readonly steps: Readonly<Record<Id, string>>;
}

export function draftFromWorkflow(workflow: Workflow): Draft {
  const { trigger } = workflow;
  return {
    name: workflow.name,
    kind: trigger.kind,
    schedule: trigger.kind === "schedule" ? trigger.every : "",
    eventName: trigger.kind === "event" ? trigger.name : "",
    projectId: workflow.projectId ?? null,
    steps: workflow.steps.map((step) => ({ ...step })),
  };
}

export function triggerOf(draft: Draft): WorkflowTrigger {
  switch (draft.kind) {
    case "manual":
      return { kind: "manual" };
    case "schedule":
      return { kind: "schedule", every: draft.schedule.trim() };
    case "event":
      return { kind: "event", name: draft.eventName.trim() };
  }
}

/**
 * Checks a draft before it is saved. `hasFolders` maps an agent id to whether it has folder grants: with it, steps that run at the same
 * time must use agents without folder access (rule A of ADR-114). Without it that rule is left to the store.
 */
export function validateDraft(draft: Draft, hasFolders?: ReadonlyMap<Id, boolean>): DraftErrors {
  const steps: Record<Id, string> = {};
  for (const step of draft.steps) {
    if (step.agentId === "") steps[step.id] = "Choose an agent.";
    else if (step.prompt.trim() === "") steps[step.id] = "Write the task.";
  }
  for (const issue of graphIssues(draft.steps)) {
    if (issue.kind === "cycle") {
      for (const id of issue.ids) steps[id] ??= "These steps wait for each other. Remove one of the waits.";
    } else if (issue.kind === "unknown_dependency" || issue.kind === "self_dependency") {
      steps[issue.id] ??= "This step waits for a step that cannot be waited for.";
    }
  }
  if (hasFolders !== undefined) {
    const agentOf = new Map(draft.steps.map((step) => [step.id, step.agentId]));
    const pair = parallelWriterPair(draft.steps, (id) => hasFolders.get(agentOf.get(id) ?? "") === true);
    if (pair !== null) {
      for (const id of pair) steps[id] ??= "Steps that run at the same time need agents without folder access.";
    }
  }
  return {
    ...(draft.name.trim() === "" ? { name: "Write a name." } : {}),
    ...(draft.kind === "schedule" && draft.schedule.trim() === "" ? { schedule: "Write when it runs." } : {}),
    ...(draft.kind === "event" && draft.eventName.trim() === "" ? { eventName: "Write the event name." } : {}),
    steps,
  };
}

export const hasErrors = (errors: DraftErrors): boolean =>
  errors.name !== undefined ||
  errors.schedule !== undefined ||
  errors.eventName !== undefined ||
  Object.keys(errors.steps).length > 0;

/** The next free step id: "s1", "s2", ... */
export function nextStepId(steps: ReadonlyArray<WorkflowStep>): Id {
  const used = steps.map((step) => /^s(\d+)$/.exec(step.id)?.[1]).map((n) => (n === undefined ? 0 : Number(n)));
  return `s${Math.max(0, ...used) + 1}`;
}

export const canAddStep = (steps: ReadonlyArray<unknown>): boolean => steps.length < MAX_STEPS;

export function addStep(steps: ReadonlyArray<WorkflowStep>, agentId: Id): ReadonlyArray<WorkflowStep> {
  return canAddStep(steps) ? [...steps, { id: nextStepId(steps), agentId, prompt: "" }] : steps;
}

/** Removes a step. The steps that waited for it stop waiting for it (a list that becomes empty is kept: that step starts at once). */
export function removeStep(steps: ReadonlyArray<WorkflowStep>, id: Id): ReadonlyArray<WorkflowStep> {
  return steps
    .filter((step) => step.id !== id)
    .map((step) => (step.dependsOn?.includes(id) ? { ...step, dependsOn: step.dependsOn.filter((dep) => dep !== id) } : step));
}

/** How a step waits (ADR-114): for the step before it, for nothing, or for the steps in a list. */
export type WaitMode = "previous" | "none" | "list";

export const waitModeOf = (step: WorkflowStep): WaitMode => (step.dependsOn === undefined ? "previous" : step.dependsOn.length === 0 ? "none" : "list");

/** The step with a new way to wait. "list" keeps the steps already chosen, or the step before when none were. */
export function withWaitMode(steps: ReadonlyArray<WorkflowStep>, id: Id, mode: WaitMode): ReadonlyArray<WorkflowStep> {
  return steps.map((step, index) => {
    if (step.id !== id) return step;
    const { dependsOn, ...rest } = step;
    if (mode === "previous") return rest;
    if (mode === "none") return { ...rest, dependsOn: [] };
    const before = steps[index - 1]?.id;
    return { ...rest, dependsOn: dependsOn !== undefined && dependsOn.length > 0 ? dependsOn : before === undefined ? [] : [before] };
  });
}

/** Adds or removes one step in the list a step waits for. */
export function toggleWait(steps: ReadonlyArray<WorkflowStep>, id: Id, on: Id, waits: boolean): ReadonlyArray<WorkflowStep> {
  return steps.map((step) => {
    if (step.id !== id || step.id === on) return step;
    const current = step.dependsOn ?? [];
    const next = waits ? (current.includes(on) ? current : [...current, on]) : current.filter((dep) => dep !== on);
    return { ...step, dependsOn: next };
  });
}

/** Moves a step by `delta` places (-1 up, +1 down). It stays in place at the ends. */
export function moveStep(steps: ReadonlyArray<WorkflowStep>, id: Id, delta: -1 | 1): ReadonlyArray<WorkflowStep> {
  const from = steps.findIndex((step) => step.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= steps.length) return steps;
  const next = [...steps];
  const [moved] = next.splice(from, 1);
  if (moved) next.splice(to, 0, moved);
  return next;
}

/** Layout for `steps`: saved positions kept, removed ids dropped, new steps placed after the one before. */
export function layoutFor(
  steps: ReadonlyArray<WorkflowStep>,
  saved: Readonly<Record<string, Point>>,
): Readonly<Record<string, Point>> {
  const ids = [TRIGGER_ID, ...steps.map((step) => step.id)];
  const out: Record<string, Point> = {};
  ids.forEach((id, index) => {
    const own = saved[id];
    if (own) {
      out[id] = own;
      return;
    }
    const before = ids[index - 1];
    const from = before ? (out[before] ?? resolveLayout(ids, saved)[before]) : undefined;
    out[id] = from
      ? { x: from.x + NODE_W + NODE_GAP, y: defaultPosition(index).y }
      : defaultPosition(index);
  });
  return out;
}

/** The patch that saves a draft. */
export function draftToPatch(draft: Draft, workflow: Workflow): Pick<Workflow, "name" | "trigger" | "projectId" | "steps" | "layout"> {
  return {
    name: draft.name.trim(),
    trigger: triggerOf(draft),
    projectId: draft.projectId ?? null,
    steps: draft.steps.map((step) => ({ ...step, prompt: step.prompt.trim() })),
    layout: layoutFor(draft.steps, workflow.layout),
  };
}
