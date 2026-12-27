import type { RunProgress, WorkflowsApi } from "./orbitApi";
import { orbitNotFound, crudFor, type MockCollection } from "./mockCollection";
import { graphIssues } from "../workflows/workflowGraph";
import type { Agent, Id, NewWorkflow, RunResult, Workflow, WorkflowRunRecord, WorkflowStep } from "./types";

const HISTORY_LIMIT = 20;
/** Equal to `MAX_STEPS` in automations/geometry.ts and in the Rust store. */
const MAX_STEPS = 8;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface MockWorkflowDeps {
  readonly workflows: MockCollection<Workflow>;
  readonly agents: MockCollection<Agent>;
  readonly history: ReadonlyArray<WorkflowRunRecord>;
  readonly iso: () => string;
  /** How long one step takes in a run. Default 700 ms. */
  readonly stepMs: number;
}

/** The workflows part of the mock client: CRUD plus run, enable, duplicate and history. */
export function createMockWorkflows(deps: MockWorkflowDeps): WorkflowsApi {
  const { workflows, agents, iso, stepMs } = deps;
  let history: ReadonlyArray<WorkflowRunRecord> = structuredClone([...deps.history]);
  let runCounter = history.length;
  const crud = crudFor(workflows, (input: NewWorkflow, id: Id): Workflow => ({
    id,
    name: input.name,
    enabled: true,
    trigger: input.trigger,
    steps: input.steps ?? [],
    layout: input.layout ?? { trigger: { x: 0, y: 0 } },
    lastRunAt: null,
  }));
  const find = (id: Id): Workflow => {
    const found = workflows.rows().find((row) => row.id === id);
    if (!found) throw orbitNotFound("workflows", id);
    return found;
  };

  const checkSteps = (steps: ReadonlyArray<WorkflowStep> | undefined) => {
    if (steps && steps.length > MAX_STEPS) throw new Error(`Orbit mock: an automation has at most ${MAX_STEPS} steps.`);
    // The store refuses an unknown dependency, a step that waits for itself and a circle (ADR-114).
    if (steps && graphIssues(steps).length > 0) throw new Error("Orbit mock: the steps of an automation wait for each other in a way that cannot run.");
  };

  return {
    ...crud,
    async create(input) {
      checkSteps(input.steps);
      return crud.create(input);
    },
    async update(id, patch) {
      checkSteps(patch.steps);
      return crud.update(id, patch);
    },
    async remove(id) {
      await crud.remove(id);
      history = history.filter((record) => record.workflowId !== id);
    },
    async run(id, onProgress) {
      const workflow = find(id);
      if (workflow.steps.length === 0) throw new Error("Orbit: this automation has no steps.");
      const emit = (progress: RunProgress) => onProgress?.(progress);
      const startedAt = iso();
      emit({ kind: "started" });
      let failed = false;
      let ran = 0;
      for (const step of workflow.steps) {
        if (failed) {
          emit({ kind: "step", stepId: step.id, state: "skipped" });
          continue;
        }
        emit({ kind: "step", stepId: step.id, state: "running" });
        await sleep(stepMs);
        ran += 1;
        const agent = agents.rows().find((row) => row.id === step.agentId);
        failed = agent === undefined || agent.status === "failed";
        emit({ kind: "step", stepId: step.id, state: failed ? "failed" : "ok" });
      }
      const result: RunResult = failed ? "failed" : "ok";
      const record: WorkflowRunRecord = {
        id: `run-new-${++runCounter}`,
        workflowId: id,
        startedAt,
        durationMs: ran * stepMs,
        result,
      };
      history = [record, ...history];
      emit({ kind: "finished", result });
      workflows.replace(id, (row) => ({ ...row, lastRunAt: startedAt }));
      return { workflowId: id, startedAt, result, durationMs: record.durationMs };
    },
    async setEnabled(id, enabled) {
      return workflows.replace(id, (workflow) => ({ ...workflow, enabled }));
    },
    async duplicate(id) {
      const source = find(id);
      return workflows.add({
        ...structuredClone(source),
        id: workflows.newId(),
        name: `${source.name} copy`,
        enabled: false,
        lastRunAt: null,
      });
    },
    async history(id) {
      find(id);
      return history.filter((record) => record.workflowId === id).slice(0, HISTORY_LIMIT);
    },
    async runner() {
      return { available: true };
    },
  };
}
