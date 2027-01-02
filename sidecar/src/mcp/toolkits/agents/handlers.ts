import type { prepareAdvice } from "../../../goals/TeamConsultation.ts";
import { implementationTask, isolationBase } from "../../../workspace/checkoutOwnership.ts";
import { supervisedRequest, proposalInstruction } from "@orbit/shared/goalProgress";
import { previousAutomaticAgent } from "../../../agents/AgentEvaluation.ts";
import { desktopRouting, routingProfiles, rankSpecialists } from "../../../agents/SpecialistRouting.ts";
import { pluginProgress, homeExtension, homeWidgets, workerCommands, type GoalError, OrchestratorMcpFailure, TaskRunError, TaskRunId, type ThreadId, TrimmedNonEmptyString } from "@orbit/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

import {
  type AgentText,
  agentRunPrompt,
  describeAgentList,
  describeProposed,
  describeRunContinued,
  describeSkillCreated,
  describeRunStarted,
  resolveDelegatedModelSelection,
  toAgentCommand,
} from "../../../agents/AgentReply.ts";
import { agentAssignmentKey, prepareAgentAssignment, withAssignmentLaunchLock } from "../../../agents/prepareAgentAssignment.ts";
import { sendComputerCommand } from "../../../computer/ComputerClient.ts";
import { isOwnerChat } from "../../../agents/OwnerChat.ts";
import { adaptTeam } from "../../../goals/ProjectLearning.ts";
import * as GoalService from "../../../goals/GoalService.ts";
import * as ProjectTeamService from "../../../goals/ProjectTeamService.ts";
import { ProjectService } from "../../../project/ProjectService.ts";
import { guideBlock } from "../../../bots/ProjectGuide.ts";
import { notesBlock } from "../../../projectNotes/ProjectNotesEffect.ts";
import { coordinatedSplit, listedAgents, resolveAgent, validateSplit } from "../../../goals/GoalPortions.ts";
import { MAX_DELEGATION_DEPTH, delegationDepth, depthLimitMessage } from "../../../delegation/DelegationLimits.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { botAgentId, botOfChat, nameJob, openPlan, saveUsedLessons } from "../../../bots/ProjectBots.ts";
import { checkPlan, planRisks } from "../../../bots/PlanRisk.ts";
import { projects } from "../../../workflows/BotStore.ts";
import * as TaskRunService from "../../../taskRuns/TaskRunService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import { loadCaller, unavailable } from "../../threadAccess.ts";
import { AgentsToolkit } from "./tools.ts";

/** Maximum agent-to-agent delegation hops before refusing further `agent(run)` calls (ADR-082, shared since ADR-124). */
export const MAX_AGENT_CALL_DEPTH = MAX_DELEGATION_DEPTH;

/** A success returns its words. Every other outcome is a failure, so no model reads it as done. */
const result = (outcome: AgentText) =>
  outcome.ok
    ? Effect.succeed({ text: outcome.text })
    : Effect.fail(new OrchestratorMcpFailure({ code: "capability_denied", message: outcome.text }));

/** A failed goal read or write is a refusal the model can read. */
const goalFailure = (error: GoalError) => new OrchestratorMcpFailure({ code: "capability_denied", message: error.message });

/** A missing task run permits owner actions. A failed lookup leaves the caller's role unknown. */
const readCallerRun = (taskRuns: TaskRunService.TaskRunService["Service"], threadId: ThreadId) =>
  taskRuns.latestForThread(threadId).pipe(
    Effect.mapError(() => new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: "The Board task for the calling chat could not be checked.",
    })),
  );

const catalogText = JSON.stringify({version:1,pluginProgress,workerCommands,homeWidgets,example:homeExtension(["Workload bars"])});

const automatic = (agent?: string) => !agent?.trim() || agent.trim().toLowerCase() === "auto";
const assignmentText = (row: { title?: string | undefined; instructions?: string | undefined }) =>
  [row.title, row.instructions].filter(Boolean).join("\n");

export interface AgentsLayerOptions {
  readonly advice?: Effect.Success<typeof prepareAdvice> | undefined;
  readonly sendCommand?: typeof sendComputerCommand;
}

// The hub makes the task. This layer starts the run in the project, with the model and the rights of the calling thread (ADR-082).
export const layerWith = (options: AgentsLayerOptions = {}) => {
  const sendCommand = options.sendCommand ?? sendComputerCommand;
  // G3: the manager proposes a split. The sidecar stores it and the owner decides.
  // ADR-185: the bot of the project plans in its own chats. The managers of older goals keep their split until those goals end.
  const splitFlow = Effect.fn("agent.split")(function* (input: { readonly portions?: Parameters<typeof validateSplit>[0];readonly coordinated?:boolean|undefined;readonly designer?:string|undefined;readonly reviewer?:string|undefined;readonly title?:string|undefined;readonly lessons?:ReadonlyArray<string>|undefined }) {
    const { caller, threads } = yield* loadCaller();
    if (caller === undefined) {
      return yield* result({ ok: false, text: "This call has no thread, so no project to work in. Call agent from a chat." });
    }
    const taskRuns = yield* TaskRunService.TaskRunService;
    const goals = yield* GoalService.GoalService;
    const callerRun = yield* readCallerRun(taskRuns, caller.id);
    // ADR-185. A bot chat has no run of its own. Each plan makes its own job, so one chat can have many jobs.
    const sql = yield* SqlClient.SqlClient;
    const bot = callerRun === null ? yield* botOfChat(sql, caller).pipe(Effect.mapError(unavailable)) : null;
    if (callerRun === null && bot === null)
      return yield* result({ ok: false, text: "split works only in a chat with the bot of the project. Tell the owner to open one, or use action run." });
    if (bot !== null && caller.interactionMode === "plan")
      return yield* result({ ok: false, text: "This chat is in Plan, so no work can start. Finish the questions and the brief. The owner presses Build to start the work." });
    const goalId = callerRun?.taskId ?? (yield* openPlan(sql, caller.id).pipe(Effect.mapError(unavailable)));
    let goal = goalId === null ? null : yield* goals.get(goalId).pipe(Effect.mapError(goalFailure));
    if (goal === null && bot === null) return yield* result({ ok: false, text: "This task is not a goal, so it has no split. Do not call split here." });
    if (goal !== null && goal.status !== "planning" && goal.status !== "proposed") {
      return yield* result({
        ok: false,
        text: goal.status === "stopped" ? "The owner stopped this goal." : "The goal already has an approved split. Follow the work in its chat.",
      });
    }
    const listed = yield* Effect.promise(() => sendCommand({ cmd: "agent", op: "list" }));
    const agents = listed.kind === "reply" && listed.reply.ok === true ? listedAgents(listed.reply) : null;
    if (agents === null) return yield* result({ ok: false, text: describeAgentList(listed).text });
    let portions = input.portions;
    if(input.coordinated){
      const work=portions?.[0];
      if(!desktopRouting || portions?.length!==1 || !work?.title?.trim() || !work.instructions?.trim() ||
        !work.outputs?.length || !work.criteria?.length || work.dependsOn?.length || work.reviewRole || work.consultation || work.correctOnce)
        return yield* result({ok:false,text:"Supply one local implementation with a title, instructions, criteria and file outputs to coordinate."});
      portions=coordinatedSplit(work,input.designer,input.reviewer);
    }
    if (!desktopRouting && portions?.some(row => row.reviewRole || row.consultation || row.correctOnce)) {
      return yield* result({ok:false,text:"Independent review roles require the macOS desktop."});
    }
    const reasons = new Map<number,string>();
    if (desktopRouting && portions?.some(row => automatic(row.agent))) {
      const lessons = yield* (goals.lessons?.(caller.projectId) ?? Effect.succeed([]));
      const profiles = yield* Effect.promise(routingProfiles);
      const outcomes = yield* (taskRuns.evaluation?.(caller.projectId) ?? Effect.succeed([]));
      const busy = new Set(yield* taskRuns.activeAgentIds().pipe(Effect.orElseSucceed(()=>[])));
      const chosen = new Map<number,string>();
      const available = new Set(agents.map(agent=>agent.id));
      portions = portions.map((row,index) => {
        if (!automatic(row.agent)) {
          const named = resolveAgent(agents,row.agent??"");
          if(named)chosen.set(index+1,named.id);
          return row;
        }
        const authors = new Set(row.reviewRole==="review" ? row.dependsOn?.map(n=>chosen.get(n)) : []);
        const reserved = input.coordinated && index===0 ? resolveAgent(agents,portions?.[1]?.agent??"")?.id : null;
        const candidates = profiles.filter(p=>available.has(p.id) && p.id!==callerRun?.agentId && p.id!==reserved && !authors.has(p.id) &&
          !(input.coordinated && index===0 && p.id===resolveAgent(agents,input.reviewer??"")?.id) &&
          !(input.coordinated && index===1 && (p.id===chosen.get(1) || p.id===resolveAgent(agents,input.reviewer??"")?.id)));
        const ranked = candidates.map(p=>({...p,busy:!!p.busy || busy.has(p.id) ||
          (!row.dependsOn?.length && [...chosen.values()].includes(p.id))}));
        const best = adaptTeam(rankSpecialists(ranked,assignmentText(row),outcomes,caller.modelSelection.model),
          lessons,assignmentText(row),[...chosen.values()],row.reviewRole==="review",caller.modelSelection.model)[0];
        if(!best)return row;
        chosen.set(index+1,best.id);
        reasons.set(index,best.reason);
        return {...row,agent:best.id};
      });
    }
    const checked = validateSplit(portions, agents, bot !== null);
    if (!checked.ok) return yield* result({ ok: false, text: `${checked.text} Fix it and call split again.` });
    if (input.coordinated && checked.portions[0]?.agentId===checked.portions[1]?.agentId)
      return yield* result({ok:false,text:"Select a designer distinct from the implementation owner."});
    if (goal === null && bot !== null) {
      const { messages } = yield* threads.getThreadRecords(caller.id, ["messages"], { messageRoles: ["user"] }).pipe(Effect.mapError(unavailable));
      const title = input.title?.trim() || checked.portions[0]!.title;
      const made = yield* Effect.promise(() => sendCommand({ cmd: "agent", op: "goal", title, detail: `Planned by ${bot.name}.` }));
      const taskId = made.kind === "reply" && made.reply.ok === true ? made.reply.task_id : undefined;
      if (typeof taskId !== "string") return yield* result({ ok: false, text: "Orbit could not save the job. Try again." });
      goal = yield* goals.create({ goalTaskId: taskId, managerAgentId: botAgentId(bot.project), managerThreadId: caller.id,
        supervised: supervisedRequest(messages) }).pipe(Effect.mapError(goalFailure));
      yield* nameJob(sql, taskId, title).pipe(Effect.mapError(unavailable));
    }
    if (goal === null) return yield* result({ ok: false, text: "Orbit could not find the job. Try again." });
    // The risk check is code. A failure to read or save it stops the split, so no plan starts unchecked.
    let risks: ReadonlyArray<string> = [];
    if (bot !== null) {
      const root = (yield* projects(sql).pipe(Effect.mapError(unavailable))).find(({ id }) => id === bot.project)?.root;
      const found = planRisks(input.title ?? "", checked.portions, [root, caller.worktreePath].filter((path) => typeof path === "string"));
      yield* saveUsedLessons(sql, goal.goalTaskId, input.lessons ?? []).pipe(Effect.mapError(unavailable));
      risks = yield* checkPlan(sql, goal.goalTaskId, found, bot.ask).pipe(Effect.mapError(unavailable));
    }
    const scheduled = yield* goals.schedule(goal.goalTaskId, checked.portions.map((part,index)=>reasons.has(index)?{...part,automaticAgent:true,routingReason:reasons.get(index)!}:part), bot !== null && (bot.ask || risks.length > 0)).pipe(Effect.mapError(goalFailure));
    if (scheduled.status === "proposed" && !scheduled.portions[0]?.supervision)
      return yield* result({ ok: true, text: `The plan waits for the approval of the owner in this chat. No work has started.${risks.length ? ` Why it waits: ${risks.join("; ")}. Do not split again with other words: this plan stays on hold until the owner decides.` : ""} Say the plan in short words${risks.length ? " and why it waits" : ""}, then end your turn.` });
    if(scheduled.portions[0]?.supervision)return yield* result({ok:true,text:"The plan is waiting for owner review on the Board. No work has started. End your turn."});
    return yield* result({ ok: true, text: `${bot === null ? "" : "Orbit found no risk in the plan, so it started without the approval of the owner. Say so in short words. "}Orbit queued the assignments. End your turn. Results and requests for help return to this chat.` });
  });

  // ADR-181 (S5, S5b). True when the caller is a chat that the owner started and that is not the run of a Board task. That chat acts for the owner.
  const isCeoChat = Effect.gen(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const { caller, threads } = yield* loadCaller();
    if (scope.thread?.subagent === true || caller === undefined || !isOwnerChat(caller)) return false;
    const taskRuns = yield* TaskRunService.TaskRunService;
    if ((yield* readCallerRun(taskRuns, caller.id)) !== null) return false;

    // Covers existing threads created by automation and an automated turn in an owner-created chat.
    const { messages } = yield* threads.getThreadRecords(caller.id, ["messages"], { messageRoles: ["user"] })
      .pipe(Effect.mapError(unavailable));
    const opening = messages[0];
    const runId = caller.activeRunId ?? caller.latestRunId;
    return opening !== undefined && opening.scheduledTaskId === undefined &&
      (runId === null || messages.some((message) => message.runId === runId) &&
        !messages.some((message) => message.runId === runId && message.scheduledTaskId !== undefined));
  });

  return McpToolAccess.toLayer(AgentsToolkit, {
    agent: McpToolAccess.actsAsCaller((input) => Effect.gen(function* () {
      // This toolkit can list agents, reach the hub, and start delegated work. Check
      // the Orbit grant before any action, including the early list/catalog paths.
      yield* McpInvocationContext.requireMcpCapability("orchestration").pipe(
        Effect.mapError((error) => new OrchestratorMcpFailure({ code: "capability_denied", message: error.message })),
      );
      if (input.action === "split") return yield* splitFlow(input);
      return yield* Effect.gen(function* () {
        if (input.action === "catalog") {
          return {text:catalogText};
        }
        if(input.action==="consult"){
          const {caller}=yield* loadCaller();
          if(!desktopRouting || !options.advice || !caller?.activeRunId || !(yield* isCeoChat))
            return yield* result({ok:false,text:"Consult a specialist from an active owner chat. For a manager use a consultation portion in the split."});
          const question=input.instructions?.trim();
          if(!question || question.length>6000)
            return yield* result({ok:false,text:"Provide a short, self-contained question in instructions."});
          const profiles=yield* Effect.promise(routingProfiles);
          const target=automatic(input.agent)
            ? rankSpecialists(profiles.filter(p=>!p.busy),question,[],caller.modelSelection.model)[0]
            : resolveAgent(profiles,input.agent!);
          if(!target)return yield* result({ok:false,text:"Choose a specific available specialist from the roster."});
          const advice=yield* options.advice(caller,{agentId:target.id,agentName:target.name,title:input.title?.trim()||"Consultation",
            instructions:question,consultation:"advice",startedTaskId:null}).pipe(
              Effect.mapError(message=>new OrchestratorMcpFailure({code:"capability_denied",message})));
          return {text:advice};
        }
        if (desktopRouting && input.action === "create") {
          return yield* result({ ok: false, text: "Use an existing teammate. Orbit copies a busy specialist at launch. Manual additions belong on the Crew page." });
        }
        const auto = desktopRouting && input.action === "run" && automatic(input.agent);
        const requested = toAgentCommand({...input, agent:auto?"auto":input.agent, action:input.action});
        if ("ok" in requested) return yield* result(requested);
        // ADR-146: a proposal makes no agent. The owner approves it on the Crew page.
        if (requested.op === "propose") {
          // ADR-181 (S5). A chat that the owner started acts as the CEO: the hub makes the agent at once when a CEO agent exists and the limits allow it.
          // The rule is here, in code. A chat that an agent started, or the run of a Board task, only proposes.
          const asCeo = yield* isCeoChat;
          const outcome = yield* Effect.promise(() => sendCommand(asCeo && requested.worker === undefined ? { ...requested, ceo: true } : requested));
          return yield* result(describeProposed(outcome));
        }
        // ADR-181 (S5b). A skill has no proposal. Only the chat of the owner may make one, and the hub checks the CEO agent and the limit.
        if (requested.op === "skill") {
          if (!(yield* isCeoChat)) {
            return yield* result({
              ok: false,
              text: "Only a chat that the owner started may make a skill. Tell the owner which skill you want, and the owner adds it on the Library page.",
            });
          }
          const outcome = yield* Effect.promise(() => sendCommand({ ...requested, ceo: true }));
          return yield* result(describeSkillCreated(outcome));
        }
        if (requested.op === "list") {
          const outcome = yield* Effect.promise(() => sendCommand(requested));
          return yield* result(describeAgentList(outcome));
        }

        // Check the calling thread and delegation depth before creating a Board task on the helper socket.
        const { caller, threads } = yield* loadCaller();
        if (caller === undefined) {
          return yield* result({
            ok: false,
            text: "This call has no thread, so no project to work in. Call agent from a chat.",
          });
        }
        const taskRuns = yield* TaskRunService.TaskRunService;
        const goals = yield* GoalService.GoalService;
        // The caller's own task, when it works on a Board task (G1: the parent of a delegation; G3: the task of a goal).
        const callerRun = yield* readCallerRun(taskRuns, caller.id);

        if (callerRun === null && (yield* botOfChat(yield* SqlClient.SqlClient, caller).pipe(Effect.mapError(unavailable))) !== null)
          return yield* result({ ok: false, text: "Do a small job yourself in this chat. Give larger work to workers with action split." });
        if(callerRun && goals.supervisedChild && (yield* goals.supervisedChild(callerRun.taskId).pipe(Effect.mapError(goalFailure))))
          return yield* result({ok:false,text:"Supervised assignments cannot delegate. Report any missing work for owner review."});
        const supervised=desktopRouting&&!callerRun?supervisedRequest((yield* threads.getThreadRecords(caller.id,["messages"],{messageRoles:["user"]}).pipe(Effect.mapError(unavailable))).messages):"";
        const identity=callerRun===null?requested:{...requested,parent_task_id:callerRun.taskId};
        const assignmentKey=yield* agentAssignmentKey(caller.id,caller.activeRunId,identity,input.clientRequestId);
        let routingReason:string|undefined;
        let targetAgent=requested.agent;
        if(auto){
          const previous=previousAutomaticAgent(assignmentKey);
          if(previous)targetAgent=previous;
          else{
            const profiles=yield* Effect.promise(routingProfiles);
            const outcomes=yield* (taskRuns.evaluation?.(caller.projectId)??Effect.succeed([]));
            const busy=new Set(yield* taskRuns.activeAgentIds().pipe(Effect.orElseSucceed(()=>[])));
            const candidates=profiles.filter(p=>p.id!==callerRun?.agentId).map(p=>({...p,busy:!!p.busy||busy.has(p.id)}));
            const best=rankSpecialists(candidates,assignmentText(input),outcomes,caller.modelSelection.model)[0];
            if(!best)return yield* result({ok:false,text:"No clear automatic match. Use action list and choose the closest existing teammate by role."});
            targetAgent=best.id;
            routingReason=best.reason;
          }
        }
        const listCommand={...requested,agent:targetAgent};
        if (desktopRouting && callerRun?.agentId === listCommand.agent) {
          return yield* result({ok:false, text:"This is already your assignment. Complete it here without delegating it back to yourself."});
        }
        const depth = yield* delegationDepth(threads, caller.id);
        if (depth >= MAX_AGENT_CALL_DEPTH) return yield* result({ ok: false, text: depthLimitMessage });

        // G3: a thread whose task is a goal may start only the portions of the approved split. Other threads are free.
        // The hub makes the Board task, so the gate runs first: a refusal leaves no task behind.
        let claim: { readonly goalTaskId: string; readonly index: number } | null = null;
        if (callerRun !== null && (yield* goals.get(callerRun.taskId).pipe(Effect.mapError(goalFailure))) !== null) {
          const listed = yield* Effect.promise(() => sendCommand({ cmd: "agent", op: "list" }));
          const agents = listed.kind === "reply" && listed.reply.ok === true ? listedAgents(listed.reply) : null;
          const target = agents === null ? null : resolveAgent(agents, listCommand.agent);
          const gate = yield* goals.gateFor(callerRun.taskId, target?.id ?? null).pipe(Effect.mapError(goalFailure));
          if (gate.kind === "refused") return yield* result({ ok: false, text: gate.text });
          if (gate.kind === "claimed") claim = gate;
        }
        const claimed = claim;
        // The portion is released on any exit that is not a success: a failure, an interrupt or a defect. Once the run owns the portion
        // (`owned`), it is not released, or a second run could take the same portion.
        let owned = false;
        const release = claimed === null ? Effect.void : goals.settle(claimed.goalTaskId, claimed.index, null).pipe(Effect.ignore);

        const proceed = Effect.gen(function* () {
        // G1: when the caller works on a Board task, that task is the parent of the new one. The main chat has no task.
        const command = callerRun === null ? listCommand : { ...listCommand, parent_task_id: callerRun.taskId };
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const read = yield* prepareAgentAssignment({ command, projectId: caller.projectId, assignmentKey, sendCommand });
        if (!("called" in read)) return yield* result(read);
        const { called } = read;
        if(supervised && !called.team.length)return yield* result({ok:false,text:"Only the bot of a project can plan a supervised project. Tell the owner to open a chat with the project bot. No assignment was started."});
        if (routingReason && taskRuns.recordRouting) yield* taskRuns.recordRouting(called.taskId,called.agentId,routingReason);
        const auto = desktopRouting && !supervised && input.isolated === undefined && !called.team.length &&
          (called.copied || implementationTask(command.title + " " + (command.detail ?? "")));
        const replicaProject = auto || (!desktopRouting && called.copied) ? yield* Effect.flatMap(ProjectService, (projects) =>
          projects.getById(caller.projectId)).pipe(Effect.mapError(unavailable)) : Option.none();
        const folder = caller.worktreePath ?? Option.getOrUndefined(replicaProject)?.workspaceRoot;
        const autoBase = auto && desktopRouting && folder ? yield* Effect.promise(() => isolationBase(folder)) : undefined;
        const isolated = input.isolated === true || !!autoBase || (!desktopRouting && called.copied === true &&
          (Boolean(caller.branch) || (Option.isSome(replicaProject) && Boolean(replicaProject.value.repositoryIdentity))));

        // ADR-181 (S3). The called agent gets the notes of the project, so a new task does not start from nothing. Empty when there are none.
        const notes = yield* notesBlock(caller.projectId);
        const guide = yield* guideBlock(yield* SqlClient.SqlClient, caller.projectId).pipe(Effect.mapError(unavailable));
        const prompt = agentRunPrompt({
          agentName: called.agentName,
          soul: called.soul,
          title: command.title,
          instructions: supervised ? supervised+"\n\n"+proposalInstruction : command.detail ?? "",
          manager: called.manager,
          team: called.team,
        }) + (guide && `\n\n${guide}`) + notes;
        // ADR-125: the run is a delegated task of the caller's active run, so its answer comes back to the caller and wakes it.
        // A caller with no active run (parent_not_active) gets the new top-level thread of ADR-082, as before.
        const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
        let delegatedTaskId: string | null = null;
        const delegate: TaskRunService.TaskRunLauncher = (skillInstructions, routed) =>
          orchestrator
            .delegateTask(scope, {
              task: prompt + skillInstructions,
              title: command.title.trim(),
              mode: "async",
              isolation: isolated ? "worktree" : "shared",
              clientRequestId: assignmentKey,
              ...(routed ? {target:{providerInstanceId:routed.instanceId,model:routed.model}} :
                called.model === null ? {} : { target: { model: called.model } }),
            }, "board", autoBase)
            .pipe(
              Effect.flatMap((task) => {
                if (task.childThreadId === null) {
                  return Effect.fail(new TaskRunError({ reason: "failed", message: "The delegated task has no local thread." }));
                }
                delegatedTaskId = task.taskId;
                return Effect.succeed(task.childThreadId);
              }),
              Effect.catchIf(
                (error) => error._tag === "OrchestratorMcpFailure" && error.code === "parent_not_active",
                () => Effect.succeed(null),
              ),
              Effect.mapError((error) =>
                error._tag === "TaskRunError" ? error : new TaskRunError({ reason: "failed", message: error.message, cause: error }),
              ),
            );

        // The goal row of a manager exists before its thread starts, so the gate holds from the first turn. The thread id is set after the start.
        const isManager = called.team.length > 0;
        if (isManager) {
          yield* goals
            .create({ goalTaskId: called.taskId, managerAgentId: called.agentId, managerThreadId: GoalService.PENDING_THREAD, starterThreadId: caller.id, supervised })
            .pipe(Effect.mapError(goalFailure));
        }
        const dropManagerGoal = isManager ? goals.remove(called.taskId).pipe(Effect.ignore) : Effect.void;

        // ADR-181 (S2). An agent keeps one chat for each project. A new task for it, from the chat that started that chat, continues it.
        // The chat must be idle, because two tasks in one chat would mix. A chat that is gone is forgotten. A task in its own worktree never continues a chat.
        const teamsOption = yield* Effect.serviceOption(ProjectTeamService.ProjectTeamService);
        const teams = Option.isSome(teamsOption) && !isManager && !isolated ? teamsOption.value : null;
        let chat: ThreadId | null = null;
        if (teams !== null && !called.copied) {
          const saved = yield* teams.agentChat(caller.projectId, called.agentId).pipe(Effect.orElseSucceed(() => null));
          if (saved !== null && saved.parentThreadId === caller.id) {
            const shell = yield* threads.getThreadShell(saved.threadId).pipe(Effect.orElseSucceed(() => null));
            if (shell === null || shell.archivedAt != null || shell.deletedAt != null) {
              yield* teams
                .clearAgentChat(caller.projectId, called.agentId)
                .pipe(Effect.catchCause((cause) => Effect.logWarning("the chat of the agent in the project was not forgotten", cause)));
            } else if (
              shell.runtimeMode === caller.runtimeMode && shell.interactionMode === caller.interactionMode &&
              !shell.pendingRuntimeRequest && shell.worktreePath === caller.worktreePath && shell.branch === caller.branch &&
              shell.activeRunId === null && !TaskRunService.ACTIVE_STATUSES.has(shell.status)
            ) {
              chat = saved.threadId;
            }
          }
        }
        const flags = { reused: false };
        const continuePrompt = [`A new task for this project: ${command.title.trim()}`, (command.detail ?? "").trim()].filter((part) => part !== "").join("\n\n") + notes;
        const continueChat: TaskRunService.TaskRunLauncher = (skillInstructions) =>
          orchestrator.sendToThread(scope, { threadId: chat as ThreadId, clientRequestId: assignmentKey, message: TrimmedNonEmptyString.make(continuePrompt + skillInstructions) }).pipe(
            Effect.map((sent) => {
              delegatedTaskId = sent.taskId ?? null;
              flags.reused = true;
              return chat;
            }),
            // The chat did not take the message: start a delegated chat as before.
            Effect.catch(() => delegate(skillInstructions)),
          );
        const started = yield* taskRuns
          .start(
            {
              taskId: called.taskId,
              agentId: called.agentId,
              projectId: caller.projectId,
              title: command.title,
              taskBrief: command.detail ?? "",
              prompt,
              // The called agent works in the project of the caller, using its preferred model if set, with no more rights than the caller.
              modelSelection: resolveDelegatedModelSelection(caller.modelSelection, called.model),
              runtimeMode: supervised?"approval-required":caller.runtimeMode,
              interactionMode: supervised?"plan":caller.interactionMode,
              ...(supervised?{readOnly:true}:{}),
              callerThreadId: caller.id,
              ...(isolated
                ? { workspaceStrategy: { type: "worktree" as const, baseRef: TrimmedNonEmptyString.make(autoBase ?? "HEAD") } }
                : caller.worktreePath
                  ? { workspaceStrategy: { type: "existing_worktree" as const, worktreePath: TrimmedNonEmptyString.make(caller.worktreePath) } }
                  : {}),
            },
            {
              inheritedModel: !called.model && chat===null,
              assignmentId: TaskRunId.make(`task-run:assignment:${called.taskId}`),
              ...(!supervised && scope.capabilities.has("orchestration") ? { launch: chat !== null ? continueChat : delegate } : {}),
            },
          )
          .pipe(
            Effect.mapError(
              (error) =>
                new OrchestratorMcpFailure({
                  code: "orchestration_error",
                  message: `${error.message} The task "${command.title}" is on the Board: the owner can press Run on it.`,
                }),
            ),
            Effect.tapError(() => dropManagerGoal),
          );
        // G3: the portion is used up by this run. A called agent with a team is a manager: its task is a goal that waits for a split.
        if (claimed !== null) {
          // Keep the reservation if recording the task ID fails after the run has started.
          owned = true;
          yield* goals.settle(claimed.goalTaskId, claimed.index, called.taskId).pipe(Effect.mapError(goalFailure));
        }
        if (isManager) {
          yield* goals.attachThread(called.taskId, started.run.threadId).pipe(Effect.mapError(goalFailure));
          // ADR-181 (S1). The first manager that starts in a project becomes its manager for good. A project that has a team keeps it.
          const teams = yield* Effect.serviceOption(ProjectTeamService.ProjectTeamService);
          if (Option.isSome(teams)) {
            yield* teams.value
              .record({ projectId: caller.projectId, managerAgentId: called.agentId, managerThreadId: started.run.threadId, goalTaskId: called.taskId })
              .pipe(Effect.catchCause((cause) => Effect.logWarning("the team of the project was not saved", cause)));
          }
        }
        // ADR-181 (S2). The first delegated chat of an agent in a project becomes its chat. The chat of a follow-up already is.
        if (teams !== null && !flags.reused && delegatedTaskId !== null) {
          yield* teams
            .recordAgentChat({ projectId: caller.projectId, agentId: called.agentId, threadId: started.run.threadId, parentThreadId: caller.id })
            .pipe(Effect.catchCause((cause) => Effect.logWarning("the chat of the agent in the project was not saved", cause)));
        }
        // Stop goal can land while the thread starts. Then the new thread must not run.
        const goalIds = [claimed?.goalTaskId, isManager ? called.taskId : undefined].filter((id): id is string => id !== undefined);
        for (const goalId of goalIds) {
          const halted = yield* goals.haltIfStopped(goalId, caller.projectId, started.run.threadId).pipe(Effect.mapError(goalFailure));
          if (halted) return yield* result({ ok: false, text: "The owner stopped this goal. The new run was stopped." });
        }
        const reply = (flags.reused ? describeRunContinued : describeRunStarted)({
            agentName: called.agentName,
            title: command.title,
            threadId: started.run.threadId,
            taskId: delegatedTaskId,
          });
        return yield* result(!desktopRouting ? reply : { ...reply, text: reply.text + (isolated
          ? " Separate checkout. Review and integrate its changes before building."
          : " Shared folder. The agent works at the same time as you. Do not edit its files. Do not wait or poll.") });
        });
        return yield* withAssignmentLaunchLock(proceed).pipe(Effect.onExit((exit) => (Exit.isSuccess(exit) || owned ? Effect.void : release)));
      });
    })),
  });
};

export const layer = layerWith();
