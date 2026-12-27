// The live Automations calls over `/orbit/api` (ADR-026). Workflows and routines are plain CRUD plus a few calls.
// Workflow execution lives in the sidecar.

import type { LiveHttp } from "./liveHttp";
import type { OrbitApi, RoutinesApi, WorkflowRun, WorkflowsApi } from "./orbitApi";
import type { Id, RunnerStatus, Workflow, WorkflowRunRecord } from "./types";

const seg = (id: Id) => encodeURIComponent(id);

export function liveWorkflows(http: LiveHttp, base: Pick<WorkflowsApi, "list" | "get" | "create" | "update" | "remove">): WorkflowsApi {
  return {
    ...base,
    // A live request accepts the run. Follow progress via the persisted history and Board.
    run: (id) => http.request<WorkflowRun>("POST", `/workflows/${seg(id)}/run`),
    setEnabled: (id, enabled) => http.request<Workflow>("PATCH", `/workflows/${seg(id)}`, { enabled }),
    duplicate: (id) => http.request<Workflow>("POST", `/workflows/${seg(id)}/duplicate`),
    cancelSteps: async (id,run,revision,cancel) => {await http.request("POST",`/workflows/${seg(id)}/executions/${seg(run)}`,{revision,cancel});},
    controlExecution: (id, run, revision, paused) => http.request<{paused:boolean}>("POST",`/workflows/${seg(id)}/executions/${seg(run)}`,{revision,paused}),
    history: async (id) => (await http.request<{ items: WorkflowRunRecord[] }>("GET", `/workflows/${seg(id)}/history`)).items,
    runner: () => http.request<RunnerStatus>("GET", "/automations/runner"),
  };
}

export function liveRoutines(http: LiveHttp, base: Pick<RoutinesApi, "list" | "get" | "create" | "update" | "remove">): RoutinesApi {
  return {
    ...base,
    pause: (id, paused) => http.request("PATCH", `/routines/${seg(id)}`, { paused }),
  };
}
