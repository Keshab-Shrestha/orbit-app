import { assignmentBudget, supervisionHold } from "@orbit/shared/goalProgress";
import { approvalTeam, decision, limitsIssue, structureIssue, supervisionReady } from "./Supervision.ts";
import type { ProjectSupervision } from "@orbit/contracts";
import { projectMap, type ProjectMap } from "./ProjectMap.ts";
import * as Clock from "effect/Clock";
import { inspectOutputs } from "./ProjectAudit.ts";
import { workspaceHold } from "../background/MacResources.ts";
import { saveProject } from "./ProjectLearning.ts";
import { acceptCheckpoint, checkpoint, workspaceStamp } from "./WorkspaceContinuity.ts";
import { priorProjects, type Lesson } from "./ProjectLearning.ts";
import { desktopRouting } from "../agents/SpecialistRouting.ts";
import {
  type ApproveGoalInput, type ProjectId,
  CommandId,
  GoalError,
  MessageId,
  ThreadId,
  GoalPortion,
  type Goal,
  type GoalStatus,
  type StopGoalResult,
} from "@orbit/contracts";
import { randomUuidV4 } from "@orbit/provider-core/server/randomUuid";
import * as KeyedLock from "@orbit/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { sendComputerCommand } from "../computer/ComputerClient.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as TaskRunService from "../taskRuns/TaskRunService.ts";
import { isBotGoal } from "../bots/ProjectBots.ts";
import { type GateDecision, RESERVED, approvedText, decideGate, rejectedText } from "./GoalPortions.ts";

// ADR-134 (G3). A goal is a Board task that a manager agent plans. The sidecar keeps the state (`goals`). The model only proposes.

interface GoalRow {
  readonly goal_task_id: string;
  readonly manager_agent_id: string;
  readonly manager_thread_id: string;
  readonly starter_thread_id: string | null;
  readonly status: string;
  readonly portions: string;
  readonly created_at: string;
  readonly updated_at: string;
}

/** The manager thread of a goal before its thread started. */
export const PENDING_THREAD = ThreadId.make("pending");


const PortionsJson = Schema.fromJsonString(Schema.Array(GoalPortion));
const parsePortions = (text: string): ReadonlyArray<GoalPortion> =>
  Option.getOrElse(Schema.decodeOption(PortionsJson)(text), () => []);

const toGoal = (row: GoalRow): Goal => ({
  goalTaskId: row.goal_task_id,
  managerAgentId: row.manager_agent_id,
  managerThreadId: ThreadId.make(row.manager_thread_id),
  ...(row.starter_thread_id ? { starterThreadId: ThreadId.make(row.starter_thread_id) } : {}),
  status: row.status as GoalStatus,
  portions: parsePortions(row.portions),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const fail = (reason: GoalError["reason"], message: string, cause?: unknown) =>
  Effect.fail(new GoalError({ reason, message, ...(cause === undefined ? {} : { cause }) }));

export interface CreateGoalInput {
  readonly goalTaskId: string;
  readonly managerAgentId: string;
  readonly managerThreadId: ThreadId;
  readonly starterThreadId?: ThreadId;
  readonly supervised?: string;
}

/** What `agent run` does from a goal thread. `claimed` means one portion is reserved: settle it with the task id of the run, or null to release it. */
export type GoalGate =
  | { readonly kind: "free" }
  | { readonly kind: "refused"; readonly text: string }
  | { readonly kind: "claimed"; readonly goalTaskId: string; readonly index: number };

export class GoalService extends Context.Service<
  GoalService,
  {
    /** Starts a goal in `planning`. A goal that exists is left as it is. */
    readonly create: (input: CreateGoalInput) => Effect.Effect<Goal, GoalError>;
    readonly get: (goalTaskId: string) => Effect.Effect<Goal | null, GoalError>;
    readonly supervisedChild?: (task:string)=>Effect.Effect<boolean,GoalError>;
    readonly lessons?: (project: ProjectId) => Effect.Effect<Lesson[]>;
    readonly list: () => Effect.Effect<ReadonlyArray<Goal>, GoalError>;
    /** `planning` or `proposed` to `proposed`. The portions have no started task yet. */
    readonly propose: (goalTaskId: string, portions: ReadonlyArray<GoalPortion>) => Effect.Effect<Goal, GoalError>;
    /** Submit immutable assignments for automatic scheduling. With `ask` they wait until the owner approves the plan. */
    readonly schedule: (goalTaskId: string, portions: ReadonlyArray<GoalPortion>, ask?: boolean) => Effect.Effect<Goal, GoalError>;
    /** Serialize a launch or resume against an explicit stop. The effect must not acquire this goal's lock. */
    readonly whileAssigned: <A, E, R>(goalTaskId: string, assignmentId: string, run: Effect.Effect<A, E, R>, expected?:ProjectSupervision, launch?:{part:GoalPortion; characters:number; accepted:(outcome:A)=>boolean}) => Effect.Effect<A | null, E | GoalError, R>;
    readonly refreshEvidence?: () => Effect.Effect<void, GoalError>;
    readonly scheduled: () => Effect.Effect<ReadonlyArray<Goal>, GoalError>;
    /** Writes scheduler state only if this goal still owns the assignment and is active. */
    readonly correctReviewed?: (expected:Goal, review:GoalPortion, submit:Effect.Effect<boolean>)=>Effect.Effect<boolean,GoalError>;
    readonly updateAssignment: (goalTaskId: string, assignment: GoalPortion, previousId?: string, consultationSize?:number) => Effect.Effect<boolean, GoalError>;
    readonly approve: (goalTaskId: string, portion?: ApproveGoalInput["portion"]) => Effect.Effect<Goal, GoalError>;
    readonly reject: (goalTaskId: string, reason?: string) => Effect.Effect<Goal, GoalError>;
    readonly stop: (goalTaskId: string) => Effect.Effect<StopGoalResult, GoalError>;
    /** The gate for `agent run` from the thread of this task. `agentId` is the resolved target, or null when it is not known. */
    readonly gateFor: (goalTaskId: string, agentId: string | null) => Effect.Effect<GoalGate, GoalError>;
    /** Sets the task id of a claimed portion, or releases it with null. */
    readonly settle: (goalTaskId: string, index: number, startedTaskId: string | null) => Effect.Effect<void, GoalError>;
    /** Sets the thread of the manager after its thread started. `create` runs before the launch, with a placeholder thread. */
    readonly attachThread: (goalTaskId: string, threadId: ThreadId) => Effect.Effect<void, GoalError>;
    /** Deletes a goal whose manager did not start. */
    readonly remove: (goalTaskId: string) => Effect.Effect<void, GoalError>;
    /**
     * ADR-181. A new objective for the manager of a project. `approved` or `stopped` goes to `planning` with no portions, so the manager can propose a new split.
     * `planning` stays as it is. `proposed` is refused: the owner decides the split first. It is also refused while an agent of the goal still works.
     */
    readonly reopen: (goalTaskId: string) => Effect.Effect<Goal, GoalError>;
    /** Sends a new objective under the goal lock and restores the previous split if sending fails. */
    readonly reopenAndSend: <A, E, R>(goalTaskId: string, send: () => Effect.Effect<A, E, R>, starterThreadId?: ThreadId, supervised?:string) => Effect.Effect<A, E | GoalError, R>;
    /** Stop goal can run while a thread starts. After the start, this stops the new thread when the goal is stopped. `true`: the goal is stopped. */
    readonly haltIfStopped: (
      goalTaskId: string,
      projectId: Parameters<ThreadManagementService.ThreadManagementService["Service"]["interruptThread"]>[0]["projectId"],
      threadId: ThreadId,
    ) => Effect.Effect<boolean, GoalError>;
  }
>()("orbit/goals/GoalService") {}

export const layerWith = (sendCommand = sendComputerCommand) => Layer.effect(
  GoalService,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const taskRuns = yield* TaskRunService.TaskRunService;
    const locks = yield* KeyedLock.make<string>();

    const readError = (cause: unknown) => new GoalError({ reason: "failed", message: "The goals could not be read.", cause });
    const writeError = (cause: unknown) => new GoalError({ reason: "failed", message: "The goal could not be saved.", cause });
    const now = DateTime.now.pipe(Effect.map((t) => DateTime.formatIso(DateTime.toUtc(t))));

    const read = (goalTaskId: string) =>
      sql<GoalRow>`SELECT goal_task_id, manager_agent_id, manager_thread_id, starter_thread_id, status, portions, created_at, updated_at FROM goals WHERE goal_task_id = ${goalTaskId}`.pipe(
        Effect.mapError(readError),
        Effect.map((rows) => (rows[0] === undefined ? null : toGoal(rows[0]))),
      );
    const need = Effect.fn("GoalService.need")(function* (goalTaskId: string) {
      const goal = yield* read(goalTaskId);
      return goal ?? (yield* fail("not_found", "That goal does not exist."));
    });

    const write = Effect.fn("GoalService.write")(function* (goal: Goal, status: GoalStatus, portions: ReadonlyArray<GoalPortion>) {
      const at = yield* now;
      // Give every split revision a distinct wake ID, even when changes share a clock tick.
      const updatedAt = at > goal.updatedAt
        ? at
        : DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(goal.updatedAt), { milliseconds: 1 }));
      const json = yield* Schema.encodeEffect(PortionsJson)(portions).pipe(Effect.mapError(writeError));
      yield* sql`UPDATE goals SET status = ${status}, portions = ${json}, updated_at = ${updatedAt} WHERE goal_task_id = ${goal.goalTaskId}`.pipe(
        Effect.mapError(writeError),
      );
      return { ...goal, status, portions, updatedAt } satisfies Goal;
    });

    const rollback = (goal: Goal) => Effect.gen(function* () {
      const json = yield* Schema.encodeEffect(PortionsJson)(goal.portions);
      yield* sql`UPDATE goals SET status = ${goal.status}, portions = ${json}, updated_at = ${goal.updatedAt}, starter_thread_id = ${goal.starterThreadId ?? null}
        WHERE goal_task_id = ${goal.goalTaskId}`;
    }).pipe(Effect.catchCause((cause) =>
      Effect.logError("Could not restore the goal after dispatch failed", { goalTaskId: goal.goalTaskId, cause }),
    ));

    if(desktopRouting)yield* sql`CREATE TABLE IF NOT EXISTS mac_project_briefs (goal TEXT PRIMARY KEY,objective TEXT NOT NULL)`.pipe(Effect.orDie);
    const supervisedChild=(task:string)=>!desktopRouting?Effect.succeed(false):sql`SELECT 1 FROM goals g, json_each(g.portions) p WHERE json_extract(g.portions,'$[0].supervision') IS NOT NULL AND json_extract(p.value,'$.startedTaskId')=${task} LIMIT 1`.pipe(Effect.map(rows=>!!rows.length),Effect.mapError(readError));
    const capture = Effect.fn("GoalService.capture")(function*(id:string,objective?:string){
      if(!desktopRouting)return;
      const change=objective?sql`INSERT OR REPLACE INTO mac_project_briefs VALUES(${id},${objective})`:sql`DELETE FROM mac_project_briefs WHERE goal=${id}`;
      yield* change.pipe(Effect.mapError(writeError));
    });
    const create: GoalService["Service"]["create"] = Effect.fn("GoalService.create")(function* (input) {
      return yield* locks.withLock(
        input.goalTaskId,
        Effect.gen(function* () {
          const existing = yield* read(input.goalTaskId);
          if (existing !== null) return existing;
          yield* capture(input.goalTaskId,input.supervised);
          const at = yield* now;
          yield* sql`
            INSERT INTO goals (goal_task_id, manager_agent_id, manager_thread_id, starter_thread_id, status, portions, created_at, updated_at)
            VALUES (${input.goalTaskId}, ${input.managerAgentId}, ${input.managerThreadId}, ${input.starterThreadId ?? null}, 'planning', '[]', ${at}, ${at})
          `.pipe(Effect.mapError(writeError));
          return yield* need(input.goalTaskId);
        }),
      );
    });

    const list: GoalService["Service"]["list"] = Effect.fn("GoalService.list")(function* () {
      const rows = yield* sql<GoalRow>`SELECT goal_task_id, manager_agent_id, manager_thread_id, starter_thread_id, status, portions, created_at, updated_at FROM goals ORDER BY created_at DESC, rowid DESC`.pipe(
        Effect.mapError(readError),
      );
      return rows.map(toGoal);
    });

    const propose: GoalService["Service"]["propose"] = Effect.fn("GoalService.propose")(function* (goalTaskId, portions) {
      return yield* locks.withLock(
        goalTaskId,
        Effect.gen(function* () {
          const goal = yield* need(goalTaskId);
          if (goal.status !== "planning" && goal.status !== "proposed") {
            return yield* fail("bad_state", `This goal is ${goal.status}. A split can be proposed only while it is planning.`);
          }
          if (goal.portions.some((p) => p.approved)) return yield* fail("bad_state", "This split already has approved work.");
          return yield* write(goal, "proposed", portions.map(({ approved: _, ...p }) => ({ ...p, startedTaskId: null })));
        }),
      );
    });

    const workspaceFor = (goal: Goal) => sql<{workspace_root:string}>`SELECT p.workspace_root FROM projection_projects p
      JOIN orchestration_v2_projection_threads t ON p.project_id=t.project_id WHERE t.thread_id=${goal.managerThreadId}
      AND t.deleted_at IS NULL AND t.archived_at IS NULL AND p.archived_at IS NULL AND p.deleted_at IS NULL
      AND json_extract(t.payload_json,'$.guestShare') IS NULL`.pipe(Effect.map(rows=>rows[0]?.workspace_root),Effect.mapError(readError));

    const schedule: GoalService["Service"]["schedule"] = (goalTaskId, portions, ask) =>
      locks.withLock(goalTaskId, Effect.gen(function* () {
        const goal = yield* need(goalTaskId);
        if ((goal.status !== "planning" && goal.status !== "proposed") || goal.portions.some((p) => p.approved)) {
          return yield* fail("bad_state", "This goal already has assignments or has stopped.");
        }
        const [brief]=desktopRouting?yield* sql<{objective:string}>`SELECT objective FROM mac_project_briefs WHERE goal=${goalTaskId}`.pipe(Effect.mapError(readError)):[];
        const root = desktopRouting && (brief||portions.some(p=>p.outputs?.length)) ? yield* workspaceFor(goal) : undefined;
        let plan:ProjectSupervision|undefined;
        if(brief){
          const issue=structureIssue(portions);
          if(issue)return yield* fail("bad_state",issue);
          const manager=yield* threadManagement.getThreadShell(goal.managerThreadId).pipe(Effect.mapError(readError));
          const stamp=root?yield* Effect.promise(()=>workspaceStamp(root)):undefined;
          if(!manager||!root||!stamp)return yield* fail("bad_state","Open the original project folder before planning.");
          const agents=yield* Effect.try({try:()=>approvalTeam(portions),catch:()=>new GoalError({reason:"bad_state",message:"Choose available specialists without browser or extra folder access."})});
          const at=yield* Clock.currentTimeMillis;
          plan={project:manager.projectId,root,stamp,objective:brief.objective,agents,paused:false,stage:"proposal",events:[],
            limits:{deadline:at+86400000,parallel:1,write:false,rebalance:false,tokens:0,dollars:0,perMillion:0,
              models:[{instanceId:manager.modelSelection.instanceId,model:manager.modelSelection.model}]}};
        }
        const assigned = yield* Effect.forEach(portions, Effect.fnUntraced(function* (portion) {
          const start = root && portion.outputs?.length ? yield* Effect.promise(()=>checkpoint(root,portion.outputs!)) : undefined;
          const assignmentId = yield* randomUuidV4;
          return {
            ...portion, assignmentId, startedTaskId: null, approved: true, ...(desktopRouting ? { execution: { audit: true, ...(start?{workspace:start.workspace,baseline:start.values}:{}) } } : {}),
            dispatchState: portion.dependsOn?.length ? "waiting" : "queued",
          } satisfies GoalPortion;
        }));
        if(plan){
          if(assigned.some(p=>p.outputs?.length && (!p.execution?.workspace||p.execution.workspace!==plan!.stamp||p.execution.baseline?.includes("unknown"))))
            return yield* fail("bad_state","Review the declared output paths and project access.");
          return yield* write(goal,"proposed",assigned.map((p,i)=>({...p,approved:false,...(i===0?{supervision:plan}:{})})));
        }
        if (ask) return yield* write(goal, "proposed", assigned.map((part) => ({ ...part, approved: false })));
        return yield* write(goal, "approved", assigned);
      }));

    const scheduled = () =>
      sql<GoalRow>`SELECT * FROM goals WHERE status = 'approved' AND EXISTS (
        SELECT 1 FROM json_each(goals.portions) AS p
        WHERE json_extract(p.value, '$.assignmentId') IS NOT NULL
          AND (json_extract(p.value, '$.dispatchState') != 'completed' OR coalesce(json_extract(p.value, '$.notified'), 0) = 0)
      ) ORDER BY created_at, rowid`.pipe(Effect.mapError(readError), Effect.map((rows) => rows.map(toGoal)));

    const whileAssigned: GoalService["Service"]["whileAssigned"] = (goalTaskId, assignmentId, run, expected, launch) =>
      locks.withLock(goalTaskId, Effect.gen(function* () {
        const goal = yield* read(goalTaskId);
        if (goal?.status !== "approved") return null;
        const plan=goal.portions[0]?.supervision;
        if(plan&&(!expected||plan.events.at(-1)?.at!==expected.events.at(-1)?.at))return null;
        const current=goal.portions.find(p=>p.assignmentId===assignmentId);
        if(!current || !supervisionReady(goal,current,yield* Clock.currentTimeMillis))return null;
        if(!plan || !launch || !(plan.limits.tokens || plan.limits.dollars))return yield* run;
        const part=launch.part;
        if(part.assignmentId!==assignmentId || part.agentId!==current.agentId || current.execution?.paused ||
          part.startedTaskId!==current.startedTaskId || current.dispatchState==="completed")return null;
        const reconciled={...current,execution:{...current.execution,tokens:part.execution?.tokens??current.execution?.tokens,
          tokenGap:part.execution?.tokenGap || current.execution?.tokenGap,reservedTokens:undefined}};
        const replace=(next:GoalPortion)=>goal.portions.map(p=>p===current?next:p);
        const {hold,reserved}=assignmentBudget({...goal,portions:replace(reconciled)},reconciled,launch.characters);
        if(hold){
          if(current.dispatchError!==hold)yield* write(goal,goal.status,replace({...reconciled,dispatchError:hold}));
          return null;
        }
        const saved=yield* write(goal,goal.status,replace({...reconciled,execution:{...reconciled.execution,reservedTokens:reserved}}));
        const outcome=yield* run;
        if(!launch.accepted(outcome))yield* write(saved,goal.status,replace(reconciled));
        return outcome;
      }));

    const updateAssignment: GoalService["Service"]["updateAssignment"] = (goalTaskId, assignment, previousId, consultationSize) =>
      locks.withLock(goalTaskId, Effect.gen(function* () {
        const goal = yield* read(goalTaskId);
        if (!goal || goal.status !== "approved" || !assignment.assignmentId) return false;
        const index = goal.portions.findIndex((p) => p.assignmentId === (previousId ?? assignment.assignmentId));
        if (previousId && (!goal.portions[index]?.automaticAgent || goal.portions[index]?.previousAssignments?.length || goal.portions[index]?.dispatchState==="completed")) return false;
        if (index < 0) return false;
        const prior = goal.portions[index]!;
        if(goal.portions[0]?.supervision && previousId && (goal.portions[0].supervision.paused || !goal.portions[0].supervision.limits.rebalance || !goal.portions[0].supervision.agents.some(a=>a.id===assignment.agentId)))return false;
        if (assignment.execution?.pendingFiles && prior.execution?.pendingFiles===undefined && prior.execution?.acceptedChanges &&
            assignment.notified) return false;
        let reserved=assignment.dispatchState==="running" ? prior.execution?.reservedTokens : undefined;
        if(consultationSize!==undefined && goal.portions[0]?.supervision){
          if(prior.dispatchState==="running" || prior.dispatchState==="completed" || prior.execution?.paused ||
             !supervisionReady(goal,prior,yield* Clock.currentTimeMillis))return false;
          const next=assignmentBudget(goal,prior,consultationSize);
          if(next.hold){
            if(prior.dispatchError!==next.hold)yield* write(goal,goal.status,goal.portions.map(p=>p===prior?{...p,dispatchError:next.hold}:p));
            return false;
          }
          reserved=next.reserved;
        }
        const saved=assignment.execution ? {...assignment,execution:{...assignment.execution,reservedTokens:reserved}} : assignment;
        yield* write(goal, goal.status, goal.portions.map((p, i) => i === index ? {...saved,...(prior.supervision?{supervision:prior.supervision}:{})} : p));
        return true;
      }));

    const correctReviewed: NonNullable<GoalService["Service"]["correctReviewed"]> = (expected,review,submit) =>
      locks.withLock(expected.goalTaskId,Effect.gen(function*(){
        const goal=yield* read(expected.goalTaskId);
        if(!goal || goal.status!=="approved" || goal.updatedAt!==expected.updatedAt)return false;
        const i=goal.portions.findIndex(p=>p.assignmentId===review.assignmentId);
        const pending=goal.portions[i];
        const index=pending?.correctionOwner;
        if(!pending || index===undefined || pending.dispatchState!=="running" ||
          pending.execution?.assessment?.state!=="pending" || review.execution?.assessment?.state!=="changes" ||
          pending.execution.assessment.packet!==review.execution.assessment.packet || pending.execution.assessment.previous ||
          !pending.dependsOn?.includes(index))return false;
        const writer=goal.portions[index];
        if(!writer?.approved || !writer.lastRunId || !writer.startedTaskId || writer.dispatchState!=="completed" ||
          !writer.outputs?.length || writer.reviewRole || writer.execution?.correction || writer.execution?.paused ||
          writer.agentId===pending.agentId || goal.portions.some((p,n)=>n!==i && p.dependsOn?.includes(index) &&
          (p.startedTaskId || p.dispatchState==="completed" || p.dispatchState==="running")))return false;
        const plan=goal.portions[0]?.supervision;
        if(plan && (!plan.limits.write || plan.stage!=="expanded" || supervisionHold({...goal,
          portions:goal.portions.map((p,n)=>n===i?review:p)},yield* Clock.currentTimeMillis)))return false;
        const budget=assignmentBudget({...goal,portions:goal.portions.map((p,n)=>n===i?review:p)},writer,writer.instructions.length+(review.result?.length??0));
        if(budget.hold || !(yield* submit))return false;
        const retry:GoalPortion={...writer,result:undefined,dispatchState:"running",notified:false,dispatchError:undefined,
          execution:{...writer.execution,reservedTokens:budget.reserved,finished:undefined,checkedCriteria:undefined,evidence:undefined,correction:writer.lastRunId}};
        const again:GoalPortion={...review,dispatchState:"waiting",dispatchError:undefined,notified:false,result:undefined,
          execution:{...review.execution,reservedTokens:undefined,evidence:undefined,decision:undefined,assessment:{...review.execution.assessment,
            previous:review.execution.assessment.findings}}};
        yield* write(goal,"approved",goal.portions.map((p,n)=>n===index?retry:n===i?again:p));
        return true;
      }));

    /** A message that starts a new run of the manager thread (G0: created by agent, source server, start immediately). */
    const wake = Effect.fn("GoalService.wake")(function* (goal: Goal, next: GoalStatus, text: string, index?: number) {
      const id = `${goal.goalTaskId}:${goal.updatedAt}:${next}${index === undefined ? "" : `:${index}`}`;
      yield* threadManagement
        .dispatch({
          type: "message.dispatch",
          createdBy: "agent",
          creationSource: "server",
          commandId: CommandId.make(`goal-wake:${id}`),
          threadId: goal.managerThreadId,
          messageId: MessageId.make(`goal-wake-message:${id}`),
          text,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
        })
        .pipe(Effect.mapError((cause) => new GoalError({ reason: "wake_failed", message: "The manager could not be woken.", cause })));
    });

    // The status is set before the wake, so a manager that starts at once already finds the new status. A failed wake puts it back.
    const moveAndWake = (goal: Goal, to: GoalStatus, portions: ReadonlyArray<GoalPortion>, text: string, index?: number) =>
      write(goal, to, portions).pipe(Effect.flatMap((moved) =>
        wake(goal, to, text, index).pipe(
          Effect.as(moved),
          Effect.onExit((exit) => Exit.isFailure(exit) ? rollback(goal) : Effect.void),
        ),
      ));

    const approve = (goalTaskId:string, portion?:ApproveGoalInput["portion"],background=false):Effect.Effect<Goal,GoalError> =>
      locks.withLock(goalTaskId, Effect.gen(function* () {
        const goal = yield* need(goalTaskId);
        const plan=goal.portions[0]?.supervision;
        if(portion?.control){
          if(!desktopRouting||!plan||goal.status==="stopped"||portion.index!==0||portion.revision!==goal.updatedAt||portion.verifyOutputs||portion.acceptWorkspace||portion.replacementAgentId)
            return yield* fail("bad_state","Refresh the supervised plan before deciding.");
          const {action}=portion.control;
          const at=yield* Clock.currentTimeMillis;
          const first=goal.portions[0]!;
          const start=action==="pilot";
          if(start!==(goal.status==="proposed") || start!==(plan.stage==="proposal"))return yield* fail("bad_state","That decision no longer applies.");
          if((action==="pause"&&plan.paused)||(action==="resume"&&!plan.paused))
            return yield* fail("bad_state","Refresh the current pause state.");
          if(action==="expand" && (plan.paused || plan.stage!=="pilot" || first.dispatchState!=="completed" || !first.result || !first.notified || first.execution?.evidence==="failed"))
            return yield* fail("bad_state","Review a successful pilot before continuing.");
          const limits=portion.control.limits??plan.limits;
          if(action==="pause"||action==="resume"){
            if(portion.control.limits)return yield* fail("bad_state","Review limits separately.");
          }else{
            const issue=limitsIssue(limits,at);
            if(issue)return yield* fail("bad_state",issue);
            if(action==="expand" && !limits.write && goal.portions.some(p=>p.outputs?.length))
              return yield* fail("bad_state","Review the declared files before allowing edits.");
            if(plan.stage==="expanded" && !limits.write && goal.portions.some(p=>p.outputs?.length && p.dispatchState!=="completed"))
              return yield* fail("bad_state","Pause the project to prevent future writes.");
            const root=yield* workspaceFor(goal);
            if(!root||root!==plan.root||plan.stamp!==(yield* Effect.promise(()=>workspaceStamp(root))))
              return yield* fail("bad_state","Project folder changed. Review a new plan.");
          }
          const label={pilot:"Approved read-only pilot",expand:"Accepted pilot and approved remaining work",pause:"Paused new work",resume:"Resumed scheduling",limits:"Updated limits"}[action];
          const next=decision({...plan,limits,paused:action==="pause"||action!=="resume"&&plan.paused,
            stage:start?"pilot":action==="expand"?"expanded":plan.stage,approvedAt:plan.approvedAt??at},at,
            label+(portion.control.limits?" · "+limits.models.map(m=>m.model).join(" / ")+" · "+(limits.tokens||"Uncapped")+" tokens · "+(limits.dollars?"$"+limits.dollars:"No spend threshold")+" · "+DateTime.formatIso(DateTime.makeUnsafe(limits.deadline)):""));
          const parts=goal.portions.map((p,i)=>({...p,approved:i===0||next.stage==="expanded",...(i===0?{supervision:next}:{})}));
          if(action==="expand"){
            const hold=supervisionHold({...goal,portions:parts},at);
            if(hold)return yield* fail("bad_state",hold);
          }
          return yield* write(goal,"approved",parts);
        }
        if(plan && !portion?.verifyOutputs && !portion?.acceptWorkspace && !portion?.replacementAgentId)
          return yield* fail("bad_state","Review the supervised project controls.");
        if(plan && portion?.replacementAgentId && (!plan.agents.some(a=>a.id===portion.replacementAgentId) || goal.portions.some((p,i)=>p.agentId===portion.replacementAgentId && (p.reviewRole==="review"&&p.dependsOn?.includes(portion.index) || goal.portions[portion.index]?.reviewRole==="review"&&goal.portions[portion.index]?.dependsOn?.includes(i)))))
          return yield* fail("bad_state","Select a specialist in the approved plan.");
        if(plan && portion && !portion.control && (plan.paused || !goal.portions[portion.index]?.approved) && !portion.verifyOutputs)
          return yield* fail("bad_state","Resume the approved plan before changing this assignment.");
        if (portion?.verifyOutputs) {
          if (!desktopRouting || portion.replacementAgentId || portion.acceptWorkspace || goal.status!=="approved" ||
            goal.updatedAt!==portion.revision || !goal.portions.every(p=>p.dispatchState==="completed"&&p.notified) ||
            !goal.portions.some(p=>p.execution?.audit&&p.outputs?.length))
            return yield* fail("bad_state","Refresh the completed plan before checking outputs.");
          const root=yield* workspaceFor(goal);
          const manager=yield* threadManagement.getThreadShell(goal.managerThreadId).pipe(Effect.mapError(readError));
          if(!root||!manager)return yield* fail("bad_state","Reopen the original project to check outputs.");
          const seen=new Set<string>();
          const parts=[...goal.portions];
          const maps=new Map<string,ProjectMap>();
          const at=yield* now;
          let changed=false;
          for(let i=parts.length-1;i>=0;i--){
            const part=parts[i]!;
            if(!part.execution?.audit||!part.outputs?.length)continue;
            const paths=part.outputs.filter(name=>!seen.has(name.normalize("NFC").toLowerCase()));
            if(!paths.length)continue;
            for(const name of paths)seen.add(name.normalize("NFC").toLowerCase());
            const run=part.startedTaskId?(yield* taskRuns.list({taskId:part.startedTaskId,history:{limit:1}}).pipe(Effect.mapError(readError))).runs[0]:null;
            const history=run?.history;
            const shell=run?yield* threadManagement.getThreadShell(run.threadId).pipe(Effect.mapError(readError)):null;
            let invalidated=paths;
            let staleInputs:string[]=[];
            if(run&&run.projectId===manager.projectId&&shell&&shell.projectId===manager.projectId&&!shell.deletedAt&&!shell.archivedAt&&
              shell.latestRunId===part.lastRunId&&!shell.activeRunId&&run.agentId===part.agentId&&history?.available&&
              history.status==="completed"&&history.runtimeId===part.lastRunId&&history.checkout){
              const folder=history.checkout;
              const hold=yield* Effect.promise(()=>workspaceHold(folder,false));
              if(hold)return yield* fail("bad_state",hold);
              const before=yield* Effect.promise(()=>workspaceStamp(folder));
              const expected=part.execution.outputWorkspace??(folder===root?part.execution.workspace:undefined);
              if(before&&(!expected||expected===before)){
                const map=maps.get(folder)??(yield* Effect.promise(()=>projectMap(folder)));
                maps.set(folder,map);
                if(map.unavailable&&part.execution.sources?.length)return yield* fail("bad_state",map.unavailable);
                const checks=yield* Effect.promise(()=>inspectOutputs(folder,map,paths.map(output=>({output,baseline:part.execution?.fingerprints?.[part.outputs!.indexOf(output)],sources:part.execution?.sources?.find(s=>s.output===output)}))));
                if(before===(yield* Effect.promise(()=>workspaceStamp(folder)))){
                  invalidated=paths.filter((_,n)=>!checks[n]?.valid);
                  staleInputs=[...new Set(checks.flatMap(c=>c.inputs))].slice(0,32);
                }
              }
            }
            if(invalidated.join("\0")!==(part.execution.invalidated??[]).join("\0")||staleInputs.join("\0")!==(part.execution.staleInputs??[]).join("\0"))changed=true;
            parts[i]={...part,execution:{...part.execution,rechecked:at,invalidated,staleInputs}};
          }
          if(background&&!changed)return goal;
          const updated=yield* write(goal,"approved",parts);
          yield* saveProject(manager.projectId,updated).pipe(Effect.provideService(SqlClient.SqlClient,sql),Effect.ignoreCause());
          return updated;
        }
        if (portion?.acceptWorkspace) {
          const part = goal.portions[portion.index];
          if (!desktopRouting || portion.replacementAgentId || goal.status!=="approved" || goal.updatedAt!==portion.revision ||
              !part?.assignmentId || !part.outputs?.length || !part.execution?.pendingFiles)
            return yield* fail("bad_state","Refresh the assignment and review its files.");
          if (part.startedTaskId && (yield* taskRuns.list({taskId:part.startedTaskId,history:{limit:1}}).pipe(Effect.mapError(readError))).runs.length)
            return yield* fail("bad_state","A run already exists. Inspect it before continuing.");
          const root = yield* workspaceFor(goal);
          const state = root ? yield* Effect.promise(()=>checkpoint(root,part.outputs!)) : undefined;
          const next = acceptCheckpoint(part,state);
          if (!next) {
            if (state && part.execution.workspace===state.workspace && !state.values.includes("unknown") &&
                state.values.some((v,i)=>v!==part.execution?.pendingFiles?.[i])) {
              const changed = {...part,execution:{...part.execution,pendingFiles:state.values},
                dispatchError:"Workspace conflict · files changed again. Review the current versions."};
              yield* write(goal,"approved",goal.portions.map((p,i)=>i===portion.index?changed:p));
            }
            return yield* fail("bad_state","Files or workspace changed again. Review the latest versions before continuing.");
          }
          return yield* write(goal,"approved",goal.portions.map((p,i)=>i===portion.index?next:p));
        }
        if (portion?.replacementAgentId) {
          const current = goal.portions[portion.index];
          if (goal.status !== "approved" || goal.updatedAt !== portion.revision || !current?.assignmentId || current.dispatchState !== "needs_attention") {
            return yield* fail("bad_state", "This assignment changed. Review its latest status before choosing a replacement.");
          }
          if (current.startedTaskId) {
            const { runs: [latest] } = yield* taskRuns.list({ taskId: current.startedTaskId, history: { limit: 1 } }).pipe(Effect.mapError(readError));
            const history = latest?.history;
            if (history?.available && (history.runtimeId !== (current.lastRunId ?? null) ||
                !["cancelled", "interrupted", "failed", "completed"].includes(history.status ?? ""))) {
              return yield* fail("bad_state", "This assignment already has new activity. Review its latest run.");
            }
          }
          const roster = yield* Effect.promise(() => sendCommand({ cmd: "agent", op: "list" }));
          if (roster.kind !== "reply" || !roster.reply.ok || !Array.isArray(roster.reply.agents)) {
            return yield* fail("failed", "Orbit could not check the agent roster.");
          }
          const replacement = roster.reply.agents.find((entry) => entry?.id === portion.replacementAgentId && entry.status !== "paused");
          if (!replacement || typeof replacement.name !== "string" || replacement.id === current.agentId) {
            return yield* fail("bad_state", "Choose another available agent from the roster.");
          }
          const updated: GoalPortion = {
            ...(current.supervision?{supervision:current.supervision}:{}),
            assignmentId: yield* randomUuidV4, agentId: portion.replacementAgentId, agentName: replacement.name,
            title: current.title, instructions: current.instructions, startedTaskId: null, approved: true, dispatchState: "queued",
            ...(desktopRouting ? {execution:{audit:true,workspace:current.execution?.workspace,baseline:current.execution?.baseline,...(plan&&current.execution?.started?{tokens:current.execution.tokens,tokenGap:current.execution.tokenGap||current.execution.tokens==null}:{})}} : current.execution ? {execution:{}} : {}),
            ...(current.criteria ? {criteria:current.criteria} : {}),
            ...(current.outputs ? {outputs:current.outputs} : {}),
            ...(current.reviewRole ? {reviewRole:current.reviewRole} : {}),
            ...(current.consultation ? {consultation:current.consultation} : {}),
            ...(current.correctionOwner!==undefined ? {correctionOwner:current.correctionOwner}:{}),
            ...(current.dependsOn ? { dependsOn: current.dependsOn } : {}),
            previousAssignments: [...current.previousAssignments ?? [], {
              assignmentId: current.assignmentId, agentId: current.agentId, agentName: current.agentName,
              startedTaskId: current.startedTaskId, reason: current.dispatchError ?? "Assignment needs attention.",
            }],
          };
          return yield* write(goal, goal.status, goal.portions.map((part, i) => i === portion.index ? updated : part));
        }
        if (goal.status !== "proposed") return yield* fail("bad_state", "This goal has no split awaiting approval.");
        if (portion && (portion.revision !== goal.updatedAt || !goal.portions[portion.index] || goal.portions[portion.index]?.approved)) {
          return yield* fail("bad_state", "The split changed. Review the current portions before approving.");
        }
        const selected = goal.portions.filter((p, i) => !p.approved && (!portion || i === portion.index));
        const portions = goal.portions.map((p) => selected.includes(p) ? { ...p, approved: true } : p);
        const complete = portions.every((p) => p.approved);
        // The scheduler starts these parts, so the chat of the bot does not need to wake.
        if (portions.every((p) => p.assignmentId)) return yield* write(goal, complete ? "approved" : "proposed", portions);
        const text = complete ? approvedText(selected) :
          `The owner approved this portion. Call agent run for it now:\n${selected[0]!.agentName}: ${selected[0]!.title}\nThe other portions still await approval.`;
        return yield* moveAndWake(goal, complete ? "approved" : "proposed", portions, text, portion?.index);
      }));

    const reject: GoalService["Service"]["reject"] = (goalTaskId, reason) =>
      locks.withLock(goalTaskId, Effect.gen(function* () {
        const goal = yield* need(goalTaskId);
        if (goal.status !== "proposed" || goal.portions.some((p) => p.approved)) {
          return yield* fail("bad_state", "Only an undecided split can be rejected.");
        }
        return yield* moveAndWake(goal, "planning", [], rejectedText(reason));
      }));

    /** Stops one thread. It returns the thread id when the thread could not be stopped. An idle thread is not a failure. */
    const interrupt = (projectId: Parameters<typeof threadManagement.interruptThread>[0]["projectId"], threadId: ThreadId, goalTaskId: string) =>
      randomUuidV4.pipe(
        Effect.flatMap((id) =>
          threadManagement.interruptThread({ projectId, threadId, commandId: CommandId.make(`goal-stop:${goalTaskId}:${id}`), reason: "The owner stopped the goal." }),
        ),
        Effect.as(null),
        Effect.orElseSucceed(() => threadId),
      );

    const stop: GoalService["Service"]["stop"] = Effect.fn("GoalService.stop")(function* (goalTaskId) {
      // Set `stopped` first, under the lock, so the manager cannot start another portion while the threads are stopped.
      const stopped = yield* locks.withLock(
        goalTaskId,
        Effect.gen(function* () {
          const goal = yield* need(goalTaskId);
          if (goal.status === "stopped") return yield* fail("bad_state", "This goal is stopped already.");
          return yield* write(goal, "stopped", goal.portions);
        }),
      );
      const failed: ThreadId[] = [];
      const note = (threadId: ThreadId | null) => {
        if (threadId !== null && !failed.includes(threadId)) failed.push(threadId);
      };
      // The manager thread is still starting (placeholder id): `haltIfStopped` stops it when it has started.
      // A bot chat may talk about another job now, so it goes on.
      if (stopped.managerThreadId !== PENDING_THREAD && !isBotGoal(stopped)) {
        const manager = yield* threadManagement.getThreadShell(stopped.managerThreadId).pipe(Effect.orElseSucceed(() => null));
        if (manager === null) note(stopped.managerThreadId);
        else note(yield* interrupt(manager.projectId, stopped.managerThreadId, goalTaskId));
      }
      for (const portion of stopped.portions) {
        if (portion.startedTaskId === null || portion.startedTaskId === RESERVED) continue;
        const runs = yield* taskRuns.list({ taskId: portion.startedTaskId }).pipe(Effect.orElseSucceed(() => null));
        if (runs === null) continue;
        for (const run of runs.runs) note(yield* interrupt(run.projectId, run.threadId, goalTaskId));
      }
      return { goal: stopped, failedThreads: failed };
    });

    const gateFor: GoalService["Service"]["gateFor"] = Effect.fn("GoalService.gateFor")(function* (goalTaskId, agentId) {
      return yield* locks.withLock(
        goalTaskId,
        Effect.gen(function* () {
          const goal = yield* read(goalTaskId);
          const decision: GateDecision = decideGate(goal, agentId);
          if (decision.kind !== "use" || goal === null) return decision.kind === "use" ? ({ kind: "free" } as const) : decision;
          yield* write(goal, goal.status, goal.portions.map((p, i) => (i === decision.index ? { ...p, startedTaskId: RESERVED } : p)));
          return { kind: "claimed", goalTaskId, index: decision.index } as const;
        }),
      );
    });

    const settle: GoalService["Service"]["settle"] = Effect.fn("GoalService.settle")(function* (goalTaskId, index, startedTaskId) {
      yield* locks.withLock(
        goalTaskId,
        Effect.gen(function* () {
          const goal = yield* need(goalTaskId);
          yield* write(goal, goal.status, goal.portions.map((p, i) => (i === index ? { ...p, startedTaskId } : p)));
        }),
      );
    });

    const attachThread: GoalService["Service"]["attachThread"] = Effect.fn("GoalService.attachThread")(function* (goalTaskId, threadId) {
      yield* locks.withLock(
        goalTaskId,
        Effect.gen(function* () {
          const at = yield* now;
          yield* sql`UPDATE goals SET manager_thread_id = ${threadId}, updated_at = ${at} WHERE goal_task_id = ${goalTaskId}`.pipe(
            Effect.mapError(writeError),
          );
        }),
      );
    });

    const remove: GoalService["Service"]["remove"] = Effect.fn("GoalService.remove")(function* (goalTaskId) {
      yield* locks.withLock(
        goalTaskId,
        Effect.gen(function*(){
          yield* sql`DELETE FROM goals WHERE goal_task_id = ${goalTaskId}`;
          if(desktopRouting)yield* sql`DELETE FROM mac_project_briefs WHERE goal=${goalTaskId}`;
        }).pipe(Effect.mapError(writeError)),
      );
    });

    const reopenGoal = Effect.fn("GoalService.reopenGoal")(function* (goal: Goal) {
      if (goal.status === "planning") return goal;
      if (goal.status === "proposed") {
        return yield* fail("bad_state", "The owner has not decided the split of the last objective yet. Wait until the owner approves or rejects it.");
      }
      for (const portion of goal.portions) {
        if (goal.status !== "stopped" && portion.assignmentId && (portion.dispatchState !== "completed" || !portion.notified)) {
          return yield* fail("bad_state", `The assignment "${portion.title}" is still open. Complete or stop the goal first.`);
        }
        if (portion.startedTaskId === RESERVED) return yield* fail("bad_state", "An agent of this project is starting now. Try again in a moment.");
        if (portion.startedTaskId === null) continue;
        const runs = yield* taskRuns.list({ taskId: portion.startedTaskId }).pipe(Effect.mapError(readError));
        const latest = runs.runs[0];
        if (latest === undefined) continue;
        const shell = yield* threadManagement.getThreadShell(latest.threadId).pipe(Effect.orElseSucceed(() => null));
        const working =
          shell !== null &&
          shell.archivedAt == null &&
          shell.deletedAt == null &&
          (shell.activeRunId !== null || TaskRunService.ACTIVE_STATUSES.has(shell.status));
        if (working) {
          return yield* fail("bad_state", `${portion.agentName} still works on "${portion.title}". Wait until the agents finish, or stop the goal.`);
        }
      }
      return yield* write(goal, "planning", []);
    });

    const reopen: GoalService["Service"]["reopen"] = (goalTaskId) =>
      locks.withLock(goalTaskId, need(goalTaskId).pipe(Effect.flatMap(reopenGoal)));

    const reopenAndSend: GoalService["Service"]["reopenAndSend"] = (goalTaskId, send, starterThreadId, supervised) =>
      locks.withLock(
        goalTaskId,
        Effect.gen(function* () {
          const goal = yield* need(goalTaskId);
          const [previous]=desktopRouting?yield* sql<{objective:string}>`SELECT objective FROM mac_project_briefs WHERE goal=${goalTaskId}`.pipe(Effect.mapError(readError)):[];
          if(goal.status==="planning" && previous && !supervised)return yield* fail("bad_state","Finish or stop the supervised plan before starting another objective.");
          const reopened = yield* reopenGoal(goal);
          const changedStarter = starterThreadId !== undefined && starterThreadId !== goal.starterThreadId;
          if (changedStarter) {
            yield* sql`UPDATE goals SET starter_thread_id = ${starterThreadId} WHERE goal_task_id = ${goalTaskId}`.pipe(Effect.mapError(writeError));
          }
          return yield* capture(goalTaskId,supervised).pipe(Effect.andThen(Effect.suspend(send)),Effect.onExit((exit) =>
            Exit.isFailure(exit) ? Effect.all([reopened !== goal || changedStarter ? rollback(goal) : Effect.void,capture(goalTaskId,previous?.objective).pipe(Effect.ignoreCause())],{discard:true}) : Effect.void));
        }),
      );

    const haltIfStopped: GoalService["Service"]["haltIfStopped"] = Effect.fn("GoalService.haltIfStopped")(function* (goalTaskId, projectId, threadId) {
      const goal = yield* read(goalTaskId);
      if (goal === null || goal.status !== "stopped") return false;
      yield* interrupt(projectId, threadId, goalTaskId);
      return true;
    });

    // A portion is "reserved" while `agent run` starts its run. A crash or an interrupt in that moment never released it, so the portion stayed
    // reserved for good and no agent could take it. No `agent run` is in flight when the sidecar starts, so every reservation left now is stale.
    // A failure here must not stop the sidecar, so it is logged.
    yield* sql<GoalRow>`SELECT goal_task_id, manager_agent_id, manager_thread_id, starter_thread_id, status, portions, created_at, updated_at FROM goals WHERE portions LIKE ${`%"${RESERVED}"%`}`.pipe(
      Effect.mapError(readError),
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) => {
          const goal = toGoal(row);
          return locks.withLock(
            goal.goalTaskId,
            write(goal, goal.status, goal.portions.map((p) => (p.startedTaskId === RESERVED ? { ...p, startedTaskId: null } : p))),
          );
        }),
      ),
      Effect.catchCause((cause) => Effect.logWarning("stale goal reservations were not cleared", cause)),
    );

    let nextRefresh=0,offset=0;
    const refreshEvidence = Effect.fn("GoalService.refreshEvidence")(function*(){
      const time=yield* Clock.currentTimeMillis;
      if(time<nextRefresh)return;
      nextRefresh=time+60000;
      const rows=yield* sql<{goal_task_id:string;updated_at:string}>`SELECT g.goal_task_id,g.updated_at FROM goals g
        JOIN orchestration_v2_projection_threads t ON t.thread_id=g.manager_thread_id
        WHERE g.status='approved' AND t.deleted_at IS NULL AND t.archived_at IS NULL AND json_extract(t.payload_json,'$.guestShare') IS NULL
        AND EXISTS (SELECT 1 FROM json_each(g.portions) p WHERE json_array_length(p.value,'$.execution.sources')>0)
        AND NOT EXISTS (SELECT 1 FROM json_each(g.portions) p WHERE json_extract(p.value,'$.dispatchState')!='completed' OR coalesce(json_extract(p.value,'$.notified'),0)=0)
        ORDER BY g.created_at DESC,g.rowid DESC LIMIT 1 OFFSET ${offset}`.pipe(Effect.mapError(readError));
      const row=rows[0];
      offset=row?offset+1:0;
      if(row)yield* approve(row.goal_task_id,{index:0,revision:row.updated_at,verifyOutputs:true},true);
    });
    return GoalService.of({ supervisedChild, refreshEvidence, lessons:Effect.fn("GoalService.lessons")((project:ProjectId)=>priorProjects(project).pipe(Effect.provideService(SqlClient.SqlClient,sql))), create, get: read, list, propose, schedule, scheduled, whileAssigned, updateAssignment, correctReviewed, approve, reject, stop, gateFor, settle, attachThread, remove, reopen, reopenAndSend, haltIfStopped });
  }),
);

export const layer = layerWith();
