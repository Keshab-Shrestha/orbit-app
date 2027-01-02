import { botLoop } from "./BotRunner.ts";
import { initDiscovery } from "./WorkflowDiscovery.ts";
import { needsCheckpoint,recoveryStep,needsWorkflowApproval,pilotKey } from "@orbit/shared/workflowPlan";
import { pilotPolicy,stepConsent } from "./PilotPolicy.ts";
import {tickOperations} from "./OperationRunner.ts";
import { requiredChecks } from "@orbit/shared/runEvidence";
import { verificationFor } from "../workspace/verification.ts";
import {proofInstruction,verifyFiles,verifyReport,workflowRuns} from "./WorkflowChecks.ts";
import * as SqlClient from "effect/sql/SqlClient";
import {requirementsForStep} from "@orbit/shared/workflowPlan";
import { macResources, workspaceHold } from "../background/MacResources.ts";
import { desktopHost } from "../desktopHost.ts";
import { periodic } from "../background/InternalWorkers.ts";
import { ProjectId, TaskRunId, TrimmedNonEmptyString, type TaskRun, type TelegramInboxError } from "@orbit/contracts";
import { concurrentPairs, effectiveDependencies, nextGraphAdvance, parallelWriterPair, type GraphStepStatus } from "@orbit/shared/workflowGraph";
import { nextRun, parseSchedule } from "@orbit/shared/workflowSchedule";
import { pickRecall, type RecallFact } from "@orbit/shared/workflowMemoryRecall";
import { joinedStepDetail } from "@orbit/shared/workflowStepDetail";
import * as Clock from "effect/Clock";
import * as Schedule from "effect/Schedule";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { sendComputerCommand, type ComputerCommand, type ComputerOutcome } from "../computer/ComputerClient.ts";
import type { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ACTIVE_STATUSES, type TaskRunService } from "../taskRuns/TaskRunService.ts";
import type { WorkflowNotice } from "../telegram/TelegramWorkflowOutbox.ts";

type Command = Extract<ComputerCommand, { cmd: "workflow" }>;
interface Step {
  readonly id: string;
  readonly agentId: string;
  readonly prompt: string;
  readonly dependsOn?: ReadonlyArray<string>;
}
interface Execution {
  readonly startedAt?: string;
  readonly paused?: boolean;
  readonly cancelledSteps?: readonly number[];
  readonly id: string;
  readonly name: string;
  readonly workflowId: string;
  readonly projectId: string;
  readonly checkout: string | null;
  readonly steps: ReadonlyArray<Step>;
  readonly taskIds: ReadonlyArray<string | null>;
}
interface Definition {
  readonly id: string;
  readonly projectId?: string;
  readonly enabled: boolean;
  readonly scheduleCheckedAtMs: number | null;
  readonly stepsReady: boolean;
  readonly trigger: { readonly kind: "manual" } | { readonly kind: "schedule"; readonly every: string } | { readonly kind: "event"; readonly name: string };
}
interface Task {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly agentId: string | null;
  readonly state: string;
}
interface Agent {
  readonly id: string;
  readonly name: string;
  readonly soul: string;
  readonly folderGrants: ReadonlyArray<string>;
  readonly browser?:boolean;
}
interface Snapshot {
  readonly workflows: ReadonlyArray<Definition>;
  readonly tasks: ReadonlyArray<Task>;
  readonly agents: ReadonlyArray<Agent>;
  readonly executions: ReadonlyArray<Execution>;
  readonly events: ReadonlyArray<readonly [name: string, key: string, at: number]>;
}

export interface WorkflowRunnerDeps {
  readonly db?:SqlClient.SqlClient;
  readonly sendCommand?: (command: ComputerCommand) => Promise<ComputerOutcome>;
  readonly projects: Pick<ProjectStoreV2["Service"], "getShell">;
  readonly taskRuns: Pick<TaskRunService["Service"], "list" | "start">;
  readonly threads: Pick<ThreadManagementService["Service"], "getThreadShell" | "getThreadRecords">;
  readonly environmentId?: string;
  readonly notify?: (notice: WorkflowNotice) => Effect.Effect<void, TelegramInboxError>;
  readonly checkoutAvailable?: (checkout: string) => Effect.Effect<boolean>;
}

class WorkflowStoreError extends Schema.TaggedError<WorkflowStoreError>()("WorkflowStoreError", {
  cause: Schema.Defect(),
  connecting: Schema.optionalKey(Schema.Boolean),
}) {}

const GRACE_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** Keep a single representative expired occurrence after downtime and the recent due slots. */
function dueSlots(schedule: string, checkedAt: number, now: number) {
  const parsed = parseSchedule(schedule);
  const nextAt = (cursor: number) => nextRun(parsed, DateTime.toDateUtc(DateTime.makeUnsafe(cursor)))?.getTime();
  const lookback = parsed.advanced !== null || parsed.freq === "minutes" || parsed.freq === "hours" ? DAY_MS : 366 * DAY_MS;
  const cutoff = now - GRACE_MS;
  let cursor = Math.max(checkedAt, now - lookback - 1);
  let expired: number | null = null;
  const recent: number[] = [];
  for (let index = 0; index <= 1_445; index += 1) {
    const next = nextAt(cursor);
    if (next === undefined || next >= cutoff || next <= cursor) break;
    expired = cursor = next;
  }
  if (expired === null && checkedAt < now - lookback) {
    const next = nextAt(checkedAt);
    if (next !== undefined && next < cutoff && next > checkedAt) expired = next;
  }
  cursor = Math.max(checkedAt, cutoff - 1);
  for (let index = 0; index <= 5; index += 1) {
    const next = nextAt(cursor);
    if (next === undefined || next > now || next <= cursor) break;
    recent.push(next);
    cursor = next;
  }
  return { expired, recent };
}

export const makeWorkflowRunner = (deps: WorkflowRunnerDeps) => {
  const send = deps.sendCommand ?? sendComputerCommand;
  const command = <T>(input: Omit<Command, "cmd">) => Effect.tryPromise({
    try: async () => {
      const result = await send({ cmd: "workflow", ...input });
      if (result.kind !== "reply" || result.reply.ok !== true) {
        throw new WorkflowStoreError({
          cause: result.kind === "reply" ? String(result.reply.message ?? "The workflow store refused the request.") : result.reason,
          connecting: result.kind === "reply"
            ? result.reply.code === "STORE_UNAVAILABLE"
            : result.reason === "connect_failed",
        });
      }
      return result.reply as T;
    },
    catch: (cause) => Schema.is(WorkflowStoreError)(cause) ? cause : new WorkflowStoreError({ cause }),
  });
  const move = (task: Task, lane: NonNullable<Command["lane"]>, note?: string) =>
    task.state === lane && !note ? Effect.void : command({ op: "move_task", task_id: task.id, lane, ...(note === undefined ? {} : { note }) }).pipe(Effect.asVoid);
  const finish = (run: Execution, note?: string) => command({ op: "finish", run_id: run.id, ...(note === undefined ? {} : { note }) });
  const notify = (run: Execution, task: TaskRun, title: string, checkout: string, kind: WorkflowNotice["kind"], key: string, result?: string) =>
    deps.notify && deps.environmentId
      ? deps.notify({
          id: `workflow:${run.id}:${key}`, title, environmentId: deps.environmentId, threadId: task.threadId,
          runId: task.id, checkout, kind, ...(result === undefined ? {} : { result }),
        })
      : Effect.void;
  const advance = Effect.fn("WorkflowRunner.advance")(function* (run: Execution, snapshot: Snapshot, savedRuns: ReadonlyMap<string, TaskRun>) {
    const projectId = ProjectId.make(run.projectId);
    const project = yield* deps.projects.getShell(projectId);
    if (project._tag === "None" || project.value.archivedAt != null) {
      yield* finish(run, "The configured project is unavailable.");
      return;
    }
    const checkout = project.value.workspaceRoot;
    if (macResources && (yield* Effect.promise(()=>workspaceHold(checkout)))) return;
    if (deps.checkoutAvailable && !(yield* deps.checkoutAvailable(checkout))) {
      yield* finish(run, "The configured checkout is unavailable on the owning machine.");
      return;
    }
    if (run.checkout !== checkout) {
      const { bound } = yield* command<{ bound: boolean }>({ op: "bind_checkout", run_id: run.id, checkout });
      if (!bound) {
        yield* finish(run, "The configured checkout changed during this run.");
        return;
      }
    }
    const actions = new Map<string, GraphStepStatus>();
    let verificationFailure:string|undefined;
    const answers = new Map<string,string>();
    const tasks = new Map<string, Task>();
    const byTaskId = new Map(snapshot.tasks.map((task) => [task.id, task]));
    const agents = new Map(snapshot.agents.map((agent) => [agent.id, agent]));
    const stepAgent = new Map(run.steps.map((step) => [step.id, agents.get(step.agentId)]));
    // Preserve the original permissions even if a sibling was cancelled.
    const parallel = new Set(concurrentPairs(run.steps).flat());
    const outputs = new Set<string>();
    for (const step of run.steps) {
      const rule = requirementsForStep(step.prompt);
      if (rule.invalid || (parallel.has(step.id) && rule.files.length) ||
          rule.files.some(file=>outputs.has(file.toLowerCase()))) {
        yield* finish(run, "Declare unique relative outputs only on sequential steps.");
        return;
      }
      for (const file of rule.files) outputs.add(file.toLowerCase());
    }
    const dependencies = effectiveDependencies(run.steps);
    const remaining=run.steps.flatMap((step,i)=>run.cancelledSteps?.includes(i)?[]:[{id:step.id,dependsOn:dependencies.get(step.id)??[]}]);
    const unsafePair = parallelWriterPair(remaining, (id) => (stepAgent.get(id)?.folderGrants.length ?? 0) > 0);
    if (unsafePair) {
      yield* finish(run, "Parallel steps require agents without folder access.");
      return;
    }
    for (const [index, step] of run.steps.entries()) {
      if (run.cancelledSteps?.includes(index)) {
        // The store has also excluded every dependent step under the same transaction.
        actions.set(step.id,"done");
        continue;
      }
      const taskId = run.taskIds[index];
      if (!taskId) continue;
      const task = byTaskId.get(taskId);
      if (!task) {
        yield* finish(run, "A workflow step task was removed.");
        return;
      }
      tasks.set(step.id, task);
      const launched = savedRuns.get(taskId);
      if (!launched) {
        if (task.state === "held") actions.set(step.id, "active");
        if (task.state === "failed" || task.state === "done") actions.set(step.id, "stopped");
        continue;
      }
      const shell = yield* deps.threads.getThreadShell(launched.threadId);
      if (!shell || shell.archivedAt != null || shell.deletedAt != null || launched.projectId !== projectId || shell.projectId !== projectId ||
          (shell.worktreePath ?? checkout) !== checkout) {
        yield* move(task, "failed");
        actions.set(step.id, "stopped");
      } else if (ACTIVE_STATUSES.has(shell.status) || shell.activeRunId !== null) {
        yield* move(task, shell.pendingRuntimeRequest || shell.status === "waiting" ? "waiting" : "working");
        if (shell.pendingRuntimeRequest) {
          yield* notify(run, launched, task.title, checkout, "tool_approval", `approval:${shell.pendingRuntimeRequest.id}`);
        }
        actions.set(step.id, "active");
      } else if (shell.status === "failed" || shell.status === "interrupted" || shell.status === "cancelled" || shell.status === "rolled_back") {
        yield* move(task, "failed");
        yield* notify(run, launched, task.title, checkout, "failed", `failed:${launched.id}`);
        actions.set(step.id, "stopped");
      } else if (shell.latestRunId != null) {
        const rule = requirementsForStep(step.prompt);
        {
          const runtime=shell.latestRunId;
          const ids=deps.db ? yield* workflowRuns(deps.db,launched.id,launched.threadId,runtime) : [runtime];
          const records=yield* deps.threads.getThreadRecords(launched.threadId,["messages","turnItems"],{turnItemRunIds:ids.length ? ids : [runtime],messageRunIds:[runtime]});
          const items=records.turnItems.filter(item=>item.runId && ids.includes(item.runId));
          const answer=records.messages.findLast(m=>m.runId===runtime && m.role==="assistant" && !m.streaming)?.text??"";
          const required=launched.skillContext?.requiredChecks ?? requiredChecks(step.prompt);
          const observed=task.state==="done" ? undefined : yield* Effect.promise(()=>verificationFor(checkout,items,required));
          const issue=(!ids.length ? "A different conversation turn replaced this step. Inspect its original result." :
            !answer.trim() ? "The step returned no final answer. Review its chat before handing off." :
            observed?.blocked ? observed.detail : rule.checks.length ? verifyReport(answer,items,observed) : null) ??
            (rule.files.length ? deps.db ? yield* verifyFiles(deps.db,task.id,checkout,step.prompt,{runtime,items}) : "File verification unavailable on this host." : null);
          answers.set(step.id,answer);
          if(issue){
            verificationFailure="Step "+(index+1)+" · "+issue;
            if(task.state!=="failed") yield* move(task,"failed",verificationFailure);
            actions.set(step.id,"stopped");
            continue;
          }
        }
        // Intermediate steps hand off automatically. Terminal steps stay available for owner review.
        const intermediate = remaining.some(other => other.dependsOn.includes(step.id));
        if (task.state !== "done" && task.state !== "held") yield* move(task, intermediate ? "done" : "waiting");
        if (task.state !== "held" && !intermediate && deps.notify && deps.environmentId) {
          const records = yield* deps.threads.getThreadRecords(launched.threadId, ["messages"]);
          const result = records.messages.findLast((message) =>
            message.role === "assistant" && message.runId === shell.latestRunId && !message.streaming)?.text;
          yield* notify(run, launched, task.title, checkout, task.state === "done" ? "result" : "review", `review:${launched.id}`, result);
        }
        actions.set(step.id, "done");
      } else {
        actions.set(step.id, "active");
      }
    }
    if (deps.db && run.cancelledSteps?.length && run.steps.some(s=>needsCheckpoint(s.prompt))) {
      yield* initDiscovery(deps.db);
      for (const index of run.cancelledSteps) {
        yield* deps.db`DELETE FROM mac_workflow_consent WHERE project=${run.projectId} AND run=${run.id} AND step=${index} AND decision=0`;
      }
    }
    const next = nextGraphAdvance(run.steps, actions);
    if (next.kind === "complete" || next.kind === "stop") {
      // Other already-started branches must settle before opening a new execution.
      if (![...actions.values()].includes("active")) {
        yield* finish(run, next.kind === "stop" ? verificationFailure ?? `Step "${next.id}" did not finish. See its Board task.` : undefined);
      }
      return;
    }
    if (next.kind !== "start") return;
    const personal=run.steps.some(step=>pilotKey(step.id));
    const policy=personal&&desktopHost&&deps.db ? yield* pilotPolicy(deps.db,{...run,taskIds:run.taskIds.filter((_,i)=>actions.get(run.steps[i]!.id)==="done")},checkout)
      .pipe(Effect.catchCause(()=>Effect.succeed({issue:"Unable to confirm workflow approval or budget."}))) : null;
    if((personal&&!policy)||(policy&&"issue" in policy)){
      yield* finish(run,policy?.issue??"Personal workflows require the original Mac profile.");
      return;
    }
    const waits = effectiveDependencies(run.steps);
    for (const id of next.ids) {
      const index = run.steps.findIndex((step) => step.id === id);
      const step = run.steps[index]!;
      const agent = stepAgent.get(id);
      if (!agent || (!project.value.defaultModelSelection&&!policy?.model)) {
        const task = tasks.get(id);
        if (task) yield* move(task, "failed", "The agent or project model is unavailable.");
        yield* finish(run, "The agent or project model is unavailable.");
        return;
      }
      let task = tasks.get(id);
      const recovering = recoveryStep(step.prompt);
      const checkpoint = needsCheckpoint(step.prompt);
      if (!task && checkpoint && (!desktopHost || !deps.db)) {
        yield* finish(run, "This checkpoint requires approval on the owning Mac.");
        return;
      }
      if (recovering && (personal || agent.browser || agent.folderGrants.length || needsWorkflowApproval(step.prompt) || requirementsForStep(step.prompt).files.length)) {
        yield* finish(run, "Recovery requires a read-only step without external actions, browser or folder grants.");
        return;
      }
      if(deps.db&&!task&&(checkpoint || (personal&&(needsWorkflowApproval(step.prompt)||agent.browser)))){
        if (checkpoint) yield* initDiscovery(deps.db);
        const decision=yield* stepConsent(deps.db,run.projectId,run.id,index,run.steps);
        if(decision<=0){
          if(decision<0){
            if (![...actions.values()].includes("active")) yield* finish(run,"The owner declined step "+(index+1)+".");
            return;
          }
          if (checkpoint && !personal) continue;
          return;
        }
      }
      if (!task) {
        const previous = yield* Effect.forEach(waits.get(id) ?? [], (dep) => {
          const prior = tasks.get(dep)!;
          return Effect.succeed({ title: prior.title, text: (answers.get(dep) ?? "").slice(0, 4_000) });
        });
        const created = yield* command<{ task: Task }>({
          op: "ensure_step", run_id: run.id, step: index, detail: joinedStepDetail(step.prompt, previous),
        });
        task = created.task;
      }
      const currentTask = task;
      const rule = requirementsForStep(step.prompt);
      if(rule.files.length){
        const issue=parallel.has(id) ? "Output steps cannot run in parallel." :
          deps.db ? yield* verifyFiles(deps.db,task.id,checkout,step.prompt) : "File verification unavailable on this host.";
        if(issue){
          yield* move(task,"failed",issue);
          yield* finish(run,issue);
          return;
        }
      }
      const memory = personal ? "" : yield* command<{ facts: ReadonlyArray<RecallFact> }>({ op: "recall" }).pipe(
        Effect.map(({ facts }) => pickRecall(facts, `${task.title}\n${task.detail}`).block),
        Effect.orElseSucceed(() => ""),
      );
      const soul = agent.soul.trim();
      const prompt = [`You are ${agent.name}.`, ...(personal?["Stop for owner approval before any external action. Never send, publish, purchase or change an external service automatically. Only change declared outputs. Stop if any input or check is missing."]:[]), ...(rule.checks.length?[proofInstruction]:[]), ...(soul ? [`Soul:\n${soul}`] : []), ...(memory ? [memory] : []), `Task: ${task.title}\n\n${task.detail}`].join("\n\n");
      const result = yield* deps.taskRuns.start({
        taskId: task.id, agentId: agent.id, projectId, title: task.title, taskBrief:step.prompt, prompt: TrimmedNonEmptyString.make(prompt),
        runtimeMode:"approval-required",
        ...(policy?{...(policy.model?{modelSelection:policy.model}:{}),...(!policy.write||!rule.files.length?{readOnly:true,interactionMode:"plan" as const}:{})}:{}),
        ...(parallel.has(id) || recovering ? { readOnly: true, interactionMode: "plan" as const } : {}),
      }, { workflow: { id: TaskRunId.make(`workflow-step:${task.id}`), checkout } }).pipe(Effect.result);
      if (result._tag === "Failure") {
        if (["concurrency_limit", "workspace_busy", "active_run"].includes(result.failure.reason)) continue;
        if (result.failure.reason === "failed" && deps.db) {
          const [receipt]=yield* deps.db`SELECT 1 FROM orchestration_v2_projection_runs r
            WHERE json_extract(r.payload_json,'$.userMessageId')=${"task-run-message:workflow-step:"+task.id} LIMIT 1`;
          if (receipt) {
            yield* Effect.logWarning("Recovering workflow step from its launch receipt", { taskId: task.id });
            continue;
          }
        }
        yield* move(currentTask, "failed", result.failure.message);
        return;
      }
      yield* move(currentTask, "working");
    }
  });

  let starting = true;
  const tick = Effect.fn("WorkflowRunner.tick")(function* (now: number) {
    const read = command<Snapshot>({ op: "list" });
    const first = starting;
    starting = false;
    const snapshot = yield* first ? read.pipe(Effect.retry({
      schedule: Schedule.exponential("100 millis"),
      times: 4,
      while: (error) => error.connecting === true,
    })) : read;
    if(desktopHost&&deps.db)yield* tickOperations(deps,deps.db,now).pipe(Effect.catch(cause=>Effect.logWarning("Operation scheduler unavailable",{cause})));
    const latest = new Map<string, TaskRun>();
    if (snapshot.executions.length > 0) {
      const { runs } = yield* deps.taskRuns.list({});
      for (const item of runs) if (!latest.has(item.taskId)) latest.set(item.taskId, item);
    }
    for (const run of snapshot.executions) {
      if (run.paused) continue;
      yield* advance(run, snapshot, latest).pipe(Effect.catch((cause) =>
        Effect.logWarning("Could not advance workflow execution", { runId: run.id, cause })));
    }
    for (const flow of snapshot.workflows) {
      if (!flow.enabled) continue;
      const active = snapshot.executions.some((run) => run.workflowId === flow.id);
      let occurrence: string | undefined;
      if (flow.trigger.kind === "schedule") {
        const schedule = flow.trigger.every;
        yield* Effect.gen(function* () {
          const { expired, recent } = dueSlots(schedule, flow.scheduleCheckedAtMs ?? now, now);
          if (expired === null && recent.length === 0 && flow.scheduleCheckedAtMs != null) return;
          const key = (at: number) => `schedule:${schedule}:${at}`;
          const miss = (at: number, note: string) =>
            command({ op: "schedule_miss", workflow_id: flow.id, occurrence: key(at), at_ms: at, note });
          if (expired !== null) yield* miss(expired, "window_expired");
          if (recent.length > 0) {
            const project = flow.projectId ? yield* deps.projects.getShell(ProjectId.make(flow.projectId)) : Option.none();
            const held = macResources && Option.isSome(project) && (yield* Effect.promise(()=>workspaceHold(project.value.workspaceRoot)));
            const unavailable = Option.isNone(project) || project.value.archivedAt != null ||
              (!held && deps.checkoutAvailable !== undefined && !(yield* deps.checkoutAvailable(project.value.workspaceRoot)));
            const reason = active ? "previous_active" : unavailable
              ? "project_missing" : !flow.stepsReady ? "steps_missing" : null;
            for (const at of recent) {
              if (reason) yield* miss(at, reason);
              else if (at !== recent.at(-1)) yield* miss(at, "superseded");
              else if (Option.isSome(project)) {
                const queued = yield* command<{ run: Execution | null }>({
                  op: "queue", workflow_id: flow.id, occurrence: key(at), checkout: project.value.workspaceRoot,
                });
                // A manual run can claim the workflow after the snapshot. An existing occurrence makes the miss a no-op.
                if (queued.run === null) yield* miss(at, "previous_active");
              }
            }
          }
          yield* command({ op: "schedule_checked", workflow_id: flow.id, occurrence: schedule, at_ms: now });
        }).pipe(Effect.catch((cause) => Effect.logWarning("Could not check workflow schedule", { workflowId: flow.id, cause })));
        continue;
      } else if (flow.trigger.kind === "event") {
        if (!flow.projectId || active) continue;
        const name = flow.trigger.name;
        const event = snapshot.events.find(([eventName, , at]) => eventName === name && at <= now && at > now - GRACE_MS);
        if (event) occurrence = `event:${name}:${event[1]}:${event[2]}`;
      }
      if (occurrence) {
        yield* command({ op: "queue", workflow_id: flow.id, occurrence }).pipe(Effect.catch((cause) =>
          Effect.logWarning("Could not queue workflow occurrence", { workflowId: flow.id, cause })));
      }
    }
  });
  return { tick };
};

export const makeLiveRunnerLoop = Effect.fn("WorkflowRunner.run")(function* (deps: WorkflowRunnerDeps) {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if(desktopHost && sql._tag==="Some") yield* botLoop(deps,sql.value).pipe(Effect.forkChild);
  const { tick } = makeWorkflowRunner(sql._tag === 'Some' ? {...deps,db:sql.value} : deps);
  const check = yield* periodic("workflow-runner","Workflow scheduling and recovery",
    Effect.flatMap(Clock.currentTimeMillis,tick));
  while (true) {
    yield* check.pipe(Effect.catch((cause) => Effect.logDebug("Workflow store unavailable", { cause })));
    yield* Effect.sleep("5 seconds");
  }
});
