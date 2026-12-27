import type { OrbitApi, Agent, Id, RunResult, Routine, Workflow, WorkflowRunRecord } from "../api";
import type { OrbitStatusTone } from "../ui";

export type AutomationKind = "workflow" | "routine";
export type AutomationState = "on" | "off" | "draft" | "failed";
export type FilterId = "all" | "schedule" | "event" | "manual";

/** One row of the list. A routine is shown as a workflow with one step. */
export interface AutomationItem {
  readonly id: Id;
  readonly kind: AutomationKind;
  readonly name: string;
  readonly state: AutomationState;
  readonly enabled: boolean;
  readonly history?: readonly WorkflowRunRecord[];
  readonly lastResult: RunResult | null;
  /** The canvas shows this. For a routine it is made from the routine. */
  readonly workflow: Workflow;
  /** A routine cannot be edited, run, copied or laid out here. */
  readonly editable: boolean;
}

export const STATE_WORD: Record<AutomationState, string> = {
  on: "On",
  off: "Off",
  draft: "Draft",
  failed: "Failed",
};
export const STATE_TONE: Record<AutomationState, OrbitStatusTone> = {
  on: "success",
  off: "idle",
  draft: "warn",
  failed: "danger",
};

export const FILTERS: ReadonlyArray<{ readonly id: FilterId; readonly label: string }> = [
  { id: "all", label: "All" },
  { id: "schedule", label: "On a timer" },
  { id: "event", label: "When something happens" },
  { id: "manual", label: "By hand" },
];

export function stateOf(enabled: boolean, stepCount: number, lastResult: RunResult | null): AutomationState {
  if (stepCount === 0) return "draft";
  if (!enabled) return "off";
  return lastResult === "failed" ? "failed" : "on";
}

export function fromWorkflow(workflow: Workflow, lastResult: RunResult | null): AutomationItem {
  return {
    id: workflow.id,
    kind: "workflow",
    name: workflow.name,
    state: stateOf(workflow.enabled, workflow.steps.length, lastResult),
    enabled: workflow.enabled,
    lastResult,
    workflow,
    editable: true,
  };
}

export function fromRoutine(routine: Routine): AutomationItem {
  const workflow: Workflow = {
    id: routine.id,
    name: routine.name,
    enabled: !routine.paused,
    trigger: { kind: "schedule", every: routine.schedule },
    steps: [{ id: "step", agentId: routine.agentId ?? "", prompt: routine.prompt }],
    layout: {},
    lastRunAt: routine.lastRunAt,
  };
  return {
    id: routine.id,
    kind: "routine",
    name: routine.name,
    state: stateOf(!routine.paused, 1, routine.lastResult),
    enabled: !routine.paused,
    lastResult: routine.lastResult,
    workflow,
    editable: false,
  };
}

export function matchesFilter(item: AutomationItem, filter: FilterId): boolean {
  return filter === "all" || item.workflow.trigger.kind === filter;
}

export function countByFilter(items: ReadonlyArray<AutomationItem>): Readonly<Record<FilterId, number>> {
  const count = (filter: FilterId) => items.filter((item) => matchesFilter(item, filter)).length;
  return { all: count("all"), schedule: count("schedule"), event: count("event"), manual: count("manual") };
}

export interface AutomationsData {
  readonly items: ReadonlyArray<AutomationItem>;
  readonly agents: ReadonlyArray<Agent>;
}

/** Workflows first, then routines. The last result of a workflow comes from its history. */
export async function loadAutomations(api: OrbitApi): Promise<AutomationsData> {
  const [workflows, routines, agents] = await Promise.all([
    api.workflows.list(),
    api.routines.list(),
    api.agents.list(),
  ]);
  const histories = await Promise.all(workflows.map((workflow) => api.workflows.history(workflow.id)));
  const items = [
    ...workflows.map((workflow, index) => ({
      ...fromWorkflow(workflow, histories[index]?.map(record => record.result).find(result => result !== "active") ?? null),
      history: histories[index] ?? [],
    })),
    ...routines.map(fromRoutine),
  ];
  return { items, agents };
}

export function agentNameOf(agents: ReadonlyArray<Agent>, agentId: Id): string {
  if (agentId === "") return "Any agent";
  return agents.find((agent) => agent.id === agentId)?.name ?? agentId;
}
