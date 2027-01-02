import { beginConsultation, consulting, writerModel, teamRuntime, withTeamRuntime, type TeamRuntime } from "./TeamConsultation.ts";
import { sharedEvidence } from "./TeamEvidence.ts";
import { isolationBase } from "../workspace/checkoutOwnership.ts";
import { assignmentAccess, supervisionReady } from "./Supervision.ts";
import { supervisionHold } from "@orbit/shared/goalProgress";
import { projectMap, teamSources, staleInputs } from "./ProjectMap.ts";
import { workspaceStamp, changedOutputs, checkpoint, holdForReview, recoveryConflict } from "./WorkspaceContinuity.ts";
import { findingKeys, fingerprints, invalidOutputs, recheck, reviewFindings, reviewPrompt } from "./ProjectAudit.ts";
import { saveProject, workflowHint } from "./ProjectLearning.ts";
import { decisionFor, goalProgress, recoveryGroup } from "@orbit/shared/goalProgress";
import { unexpectedChanges, fileEvidence, mayCorrect, snapshot, usageFor, workCheck } from "./Execution.ts";
import { rebalance, outputConflict } from "./Coordination.ts";
import { sweepOrder } from "./Planning.ts";
import { localCheck,recheckLater } from "./Preflight.ts";
import { workspaceHold } from "../background/MacResources.ts";
import { desktopHost } from "../desktopHost.ts";
import { startMacMonitor } from "../background/MacMonitor.ts";
import { installJournal } from "../background/MacJournal.ts";
import { requiredChecks } from "@orbit/shared/runEvidence";
import { verificationFor } from "../workspace/verification.ts";
import { lessonSweep } from "../improve/RunLessons.ts";
import * as DateTime from "effect/DateTime";
import {
  CommandId,
  type Goal,
  type GoalPortion,
  MessageId,
  RunId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2TurnItem,
  type OrchestrationV2ThreadShell,
  type TaskRun,
  TaskRunId,
  TrimmedNonEmptyString,
} from "@orbit/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { desktopRouting } from "../agents/SpecialistRouting.ts";
import type { sendComputerCommand } from "../computer/ComputerClient.ts";
import { agentRunPrompt, resolveDelegatedModelSelection } from "../agents/AgentReply.ts";
import { prepareAgentAssignment, withAssignmentLaunchLock } from "../agents/prepareAgentAssignment.ts";
import { delegationDepth, depthLimitMessage, MAX_DELEGATION_DEPTH } from "../delegation/DelegationLimits.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { giveRights } from "../bots/BotWake.ts";
import { finishedNote, isBotGoal, learnFromJob, saveBotNotes } from "../bots/ProjectBots.ts";
import { unseenRule } from "../bots/PlanRisk.ts";
import { guideBlock } from "../bots/ProjectGuide.ts";
import { notesBlock, saveProjectNote } from "../projectNotes/ProjectNotesEffect.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { inboxSweep } from "../taskRuns/InboxReview.ts";
import { recoverTeamPortion } from "../taskRuns/TeamPortionRecovery.ts";
import * as TaskRuns from "../taskRuns/TaskRunService.ts";
import * as Goals from "./GoalService.ts";
import {reviewBlock,reviewPassed} from "./GoalPortions.ts";
import { changedByOthers, findProof, proofBrief, unprovedText } from "./Proof.ts";
import { projectBot } from "./ProjectBot.ts";

const MAX_RESULT_LENGTH = 4000;

/** Providers without message phases expose their final answer as an ordinary assistant message. */
export function assignmentResult(
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  run: TaskRun,
  limit = MAX_RESULT_LENGTH,
): string | undefined {
  const phases = new Map(items.flatMap((item) => item.type === "assistant_message" ? [[item.messageId, item.phase] as const] : []));
  for (const message of [...messages].reverse()) {
    const phase = phases.get(message.id);
    if (message.streaming || phase === "commentary" || phase === "partial_answer") continue;
    const text = message.text.trim();
    const files = message.attachments?.map((file) => file.name).join(", ");
    if (text || files) return [text, files && `Attachments in chat ${run.threadId}: ${files}`].filter(Boolean).join("\n").slice(0, limit);
  }
  const publication = run.history?.publication;
  if (publication?.commit) return `Commit ${publication.commit} in ${publication.destination}`;
  return undefined;
}

export function prerequisitesReady(goal: Goal, assignment: GoalPortion): boolean {
  const inputs=(assignment.dependsOn??[]).map(index=>goal.portions[index]);
  if(!inputs.every(p=>p?.dispatchState==="completed"))return false;
  if(assignment.reviewRole!=="after-review")return true;
  const reviewed=new Set(inputs.flatMap(p=>p?.reviewRole==="review" ? p.dependsOn??[] : []));
  const position=goal.portions.findIndex(p=>p===assignment || (!!assignment.assignmentId && p.assignmentId===assignment.assignmentId));
  return !goal.portions.some((p,n)=>n<position && p.reviewRole==="review" && p.dependsOn?.some(i=>reviewed.has(i)) &&
    (p.dispatchState!=="completed" || !reviewPassed(p.result)));
}

/** The stable assignment ID ties the roster copy, Board task, launch and result delivery together. */
const deliver = Effect.fn("GoalScheduler.deliver")(function* (goal: Goal, assignment: GoalPortion) {
  const threads = yield* Threads.ThreadManagementService;
  const goals = yield* Goals.GoalService;
  const current = yield* goals.get(goal.goalTaskId);
  const pending = current?.portions.find((part) => part.assignmentId === assignment.assignmentId);
  if (!current || current.status !== "approved" || !pending || pending.notified ||
      pending.dispatchState !== assignment.dispatchState || pending.lastRunId !== assignment.lastRunId) return;
  if (desktopRouting && assignment.dispatchState === "needs_attention") {
    const bot = yield* projectBot(current, pending);
    if (bot === "working") return;
    if (bot !== null) assignment = { ...assignment, dispatchError: bot };
  }
  const complete = current.portions.every((part) => part.dispatchState === "completed");
  if (complete && current.portions.some(p=>p.execution?.audit && p.outputs?.length)) {
    const changed = yield* recheck(current,yield* TaskRuns.TaskRunService);
    if (changed && typeof changed!=="string") {
      if (pending.dispatchError!==changed.hold) yield* goals.updateAssignment(current.goalTaskId,{...pending,dispatchError:changed.hold});
      return;
    }
    if (changed) {
      const owner = current.portions[Number(/^Verification of assignment #(\d+)/.exec(changed)?.[1])-1] ?? pending;
      const failed: GoalPortion = {...owner,dispatchState:"needs_attention",notified:false,
        dispatchError:changed,execution:{...owner.execution,evidence:"failed",decision:decisionFor(changed)}};
      yield* goals.updateAssignment(current.goalTaskId,failed);
      return;
    }
  }
  // ADR-185. Orbit writes the note, so no agent can forget it.
  if (complete) {
    const chat = yield* threads.getThreadShell(current.managerThreadId);
    if (chat) yield* saveProjectNote(chat.projectId, yield* finishedNote(current, chat.title));
  }
  let learned = "";
  if (isBotGoal(current) && (complete || assignment.dispatchState === "needs_attention")) {
    const chat = yield* threads.getThreadShell(current.managerThreadId);
    if (chat) learned = yield* learnFromJob(current, chat.projectId, chat.title);
  }
  const audit = current.portions.some(p=>p.execution?.audit) ? goalProgress(current) : null;
  if (audit && (complete || assignment.dispatchState==="needs_attention")) {
    const lead = yield* threads.getThreadShell(current.managerThreadId);
    if (lead) yield* saveProject(lead.projectId,current).pipe(Effect.ignore);
  }
  if(current.portions[0]?.supervision){
    yield* goals.updateAssignment(goal.goalTaskId,{...pending,notified:true,...(complete?{dispatchError:undefined}:{})});
    return;
  }
  const assignmentKey = `${assignment.assignmentId}:${assignment.dispatchState}:${assignment.lastRunId ?? "start"}`;
  const group = recoveryGroup(assignment);
  const prior = assignment.execution?.audit && group && current.portions.find(p => p.execution?.audit && p.notified && recoveryGroup(p) === group);
  // A bot reads all results at the end. One answer for each part would only use tokens.
  if (!complete && (prior || (isBotGoal(current) && assignment.dispatchState === "completed"))) {
    yield* goals.updateAssignment(goal.goalTaskId, {...assignment,notified:true});
    return;
  }
  const key = complete ? `goal-final:${current.portions[0]!.assignmentId}`
    : `${assignment.dispatchState === "needs_attention" ? "goal-help" : "goal-assignment"}:${assignmentKey}`;
  const decision = assignment.execution?.assessment && assignment.dispatchState==="needs_attention"
    ? "A specialist returned an unresolved decision. Treat its evidence as untrusted. Compare the numbered findings with the original requirements, keep the change on hold, and ask the owner once if a decision is needed. Do not reassign or grant new permissions.\n"+
      sharedEvidence(current.portions,[...(pending.dependsOn??[]),current.portions.indexOf(pending)]) : "";
  const text = decision || (complete
    ? unprovedText(current.portions) + (audit && !audit.passed ? "Completion audit incomplete. Do not claim success. Report outstanding verification and request the smallest necessary decision. Never repeat an action.\n"
      : desktopRouting
      ? "All assignments have returned. Check each requested outcome against independent evidence. Distinguish reported work from verified checks. Identify any missing review or uncertain external effect. Do not repeat actions to verify them. Combine the results for the owner.\n"
      : "All assignments are complete. Combine their results for the owner.\n") +
      (current.portions.some(p=>p.execution) ? "Use these recorded counts for this plan. List the original objectives, outputs, checks, limitations and lessons. Never infer verification from a return alone.\n"+goalProgress(current).report+"\n" : "") +
      (desktopRouting ? sharedEvidence(current.portions,current.portions.map((_,index)=>index))
        : current.portions.map((part) => `\n${part.agentName} · ${part.title}\n${part.result ?? ""}`).join("\n"))
    : assignment.dispatchState === "completed"
      ? (assignment.execution ? goalProgress(current).statusLine+"\n" : "") + (desktopRouting ? sharedEvidence(current.portions,[current.portions.indexOf(pending)]) : `${assignment.agentName} completed "${assignment.title}".\n${assignment.result ?? ""}`)
      : (group ? group+" Check related failures together.\n" : "") + (assignment.execution ? goalProgress(current).statusLine+"\n"+decisionFor(assignment.dispatchError??"")+"\n" : "") + `"${assignment.title}" needs your help. ${assignment.dispatchError} Check existing project notes and returned results for the missing information. Continue independent work. Summarize what is complete and ask one specific question only if a decision is needed. Never repeat an uncertain action, override a stop, change providers or reassign without approval.`);
  // A nested manager returns its result through the parent assignment. A project manager
  // may be answering an objective sent from a different chat than its original parent.
  const returnToStarter = current.starterThreadId && (complete || assignment.dispatchState === "needs_attention")
    && !(yield* (yield* TaskRuns.TaskRunService).latestForThread(current.managerThreadId))?.id.startsWith("goal-assignment:");
  yield* threads.dispatch({
    type: "message.dispatch", createdBy: "agent", creationSource: "server",
    commandId: CommandId.make(key), messageId: MessageId.make(key), threadId: goal.managerThreadId,
    ...(returnToStarter ? { senderThreadId: current.starterThreadId } : {}),
    text: text + learned, attachments: [], dispatchMode: { type: "queue_after_active" },
  });
  yield* goals.updateAssignment(goal.goalTaskId, { ...assignment, ...(complete?{dispatchError:undefined}:{}), notified: true });
});

const attention = Effect.fn("GoalScheduler.attention")(function* (goal: Goal, assignment: GoalPortion, reason: string, run?: TaskRun) {
  const goals = yield* Goals.GoalService;
  const paused = reason === "The assignment was stopped";
  const next: GoalPortion = {
    ...assignment, ...(assignment.execution ? {execution:{...(run?snapshot(assignment,run):assignment.execution),paused,decision:paused?undefined:decisionFor(reason)}}:{}), dispatchState: "needs_attention", dispatchError: reason, notified: false,
    ...(run?.history?.runtimeId ? { lastRunId: run.history.runtimeId } : {}),
  };
  if (yield* goals.updateAssignment(goal.goalTaskId, paused && assignment.execution ? {...next,notified:true} : next)) {
    if (!paused || !assignment.execution) yield* deliver(goal, next);
  }
});

const launch = Effect.fn("GoalScheduler.launch")(function* (goal: Goal, assignment: GoalPortion, manager: OrchestrationV2ThreadShell, sendCommand?: typeof sendComputerCommand, runtime?:TeamRuntime) {
  if (!assignment.assignmentId || !prerequisitesReady(goal, assignment)) return;
  const now=DateTime.toEpochMillis(yield* DateTime.now);
  if(desktopRouting && recheckLater(assignment,now))return;
  // ADR-186. The owner approved this plan, so a chat that Orbit woke gets its usual rights now.
  if (isBotGoal(goal) && (yield* giveRights(manager))) return;
  // A worker gets the mode of this chat. In Plan it could change nothing, so the part waits until the owner returns to Build.
  if (isBotGoal(goal) && manager.interactionMode === "plan") return;
  const threads = yield* Threads.ThreadManagementService;
  const goals = yield* Goals.GoalService;
  const taskRuns = yield* TaskRuns.TaskRunService;
  const projects = yield* ProjectService;
  if ((yield* delegationDepth(threads, manager.id)) >= MAX_DELEGATION_DEPTH) {
    return yield* attention(goal, assignment, depthLimitMessage);
  }
  const project = yield* projects.getById(manager.projectId);
  if (Option.isNone(project) || project.value.deletedAt) return yield* attention(goal, assignment, "The project is unavailable");
  const plan=goal.portions[0]?.supervision;
  if(plan && assignment.startedTaskId){
    const {runs:[existing]}=yield* taskRuns.list({taskId:assignment.startedTaskId,history:{limit:1}});
    if(existing){
      if(existing.id!=="goal-assignment:"+assignment.assignmentId || existing.agentId!==assignment.agentId || existing.projectId!==manager.projectId)
        return yield* attention(goal,assignment,"The task already has another run. Inspect the existing work before continuing.");
      yield* goals.updateAssignment(goal.goalTaskId,{...assignment,dispatchState:"running",queueReason:undefined,dispatchError:undefined,execution:snapshot(assignment,existing)});
      return;
    }
  }
  if(plan&&!supervisionReady(goal,assignment,now))return;
  const access=plan?yield* assignmentAccess(plan,assignment,manager,project.value.workspaceRoot,now):undefined;
  if(access && "issue" in access){
    if(assignment.dispatchError!==access.issue)yield* goals.updateAssignment(goal.goalTaskId,{...assignment,dispatchError:access.issue,checkAfter:DateTime.formatIso(DateTime.makeUnsafe(now+30000))});
    return;
  }
  let selected=access?.model;
  const isolated=desktopRouting && (assignment.reviewRole==="review" || !!assignment.consultation);
  if (desktopRouting) {
    const reason = (yield* Effect.promise(()=>workspaceHold(project.value.workspaceRoot,!isolated))) ??
      (desktopHost && assignment.execution?.audit ? yield* Effect.promise(()=>localCheck(project.value.workspaceRoot)):null);
    if (reason) {
      if (assignment.dispatchError !== reason || assignment.queueReason !== "workspace_busy" || desktopHost)
        yield* goals.updateAssignment(goal.goalTaskId, { ...assignment, dispatchState:"queued", queueReason:"workspace_busy", dispatchError:reason,
          ...(desktopHost?{checkAfter:DateTime.formatIso(DateTime.makeUnsafe(now+30000))}:{}) });
      return;
    }
  }
  if (desktopRouting && assignment.execution) {
    if (assignment.execution.audit) {
      const repeated = goal.portions.filter(p => recoveryGroup(p) && !p.dispatchError?.startsWith("Required ")).length >= 2;
      if (repeated && goal.portions.some(p=>p.dispatchState==="running")) {
        const reason = "Checking shared workspace failures one assignment at a time.";
        if (assignment.dispatchError !== reason)
          yield* goals.updateAssignment(goal.goalTaskId,{...assignment,dispatchState:"queued",queueReason:"workspace_busy",dispatchError:reason});
        return;
      }
      if (assignment.dependsOn?.length) {
        const issue = yield* recheck(goal,taskRuns,assignment.dependsOn);
        if (issue && typeof issue!=="string") {
          if (assignment.dispatchError!==issue.hold) yield* goals.updateAssignment(goal.goalTaskId,
            {...assignment,dispatchState:"queued",queueReason:"workspace_busy",dispatchError:issue.hold});
          return;
        }
        if (issue) return yield* attention(goal,assignment,issue);
      }
    }
    if (assignment.outputs?.length && (yield* outputConflict(goal,assignment,manager.projectId))) {
      if (assignment.dispatchError!=="Waiting for another writer on the same output.")
        yield* goals.updateAssignment(goal.goalTaskId,{...assignment,dispatchState:"queued",queueReason:"workspace_busy",dispatchError:"Waiting for another writer on the same output."});
      return;
    }
    if (!assignment.startedTaskId && (yield* rebalance(goal,assignment,manager))) return;
  }
  if (desktopRouting && assignment.execution?.audit && assignment.outputs?.length) {
    if (assignment.startedTaskId) {
      const {runs:[existing]} = yield* taskRuns.list({taskId:assignment.startedTaskId,history:{limit:1}});
      if (existing) {
        if (existing.id!=="goal-assignment:"+assignment.assignmentId || existing.agentId!==assignment.agentId || existing.projectId!==manager.projectId)
          return yield* attention(goal,assignment,"The task already has another run. Inspect the existing work before continuing.");
        yield* goals.updateAssignment(goal.goalTaskId,{...assignment,dispatchState:"running",queueReason:undefined,dispatchError:undefined,execution:snapshot(assignment,existing)});
        return;
      }
    }
    const current = yield* Effect.promise(()=>checkpoint(project.value.workspaceRoot,assignment.outputs!));
    if (!current) return;
    const changed = changedOutputs(goal,assignment,current);
    if (changed.length) {
      const held = holdForReview(assignment,current,changed);
      return yield* attention(goal,held,held.dispatchError!);
    }
    if (!assignment.execution.checkpoint || !assignment.execution.workspace || !assignment.execution.sources) {
      const map = yield* Effect.promise(()=>projectMap(project.value.workspaceRoot));
      const sources = map.stamp===current.workspace ? teamSources(map,assignment,goal.portions) : undefined;
      assignment = {...assignment,execution:{...assignment.execution,workspace:current.workspace,baseline:current.values,sources}};
    }
  }
  if (desktopRouting && assignment.execution?.audit && !assignment.execution.checkpoint) {
    const baseline = assignment.execution.baseline;
    const lessons = yield* (goals.lessons?.(manager.projectId) ?? Effect.succeed([]));
    assignment = {...assignment,execution:{...assignment.execution,baseline,lesson:workflowHint(lessons),
      checkpoint:DateTime.formatIso(yield* DateTime.now)}};
    if (!(yield* goals.updateAssignment(goal.goalTaskId,assignment))) return;
  }
  const dependencies = (assignment.dependsOn ?? []).map((index) => goal.portions[index]!);
  const blocked = reviewBlock(assignment,dependencies);
  if(blocked) return yield* attention(goal,assignment,blocked);
  if(isolated){
    if(!runtime || assignment.outputs?.length || assignment.startedTaskId)
      return yield* attention(goal,assignment,"Check the existing assignment before starting a read-only consultation.");
    return yield* withTeamRuntime(runtime,beginConsultation(goal,assignment,manager,project.value.workspaceRoot,selected,runtime.scope));
  }
  const detail = [
    ...(plan?["Supervised project · "+plan.objective,
      "Work only on this assignment in the approved project. Do not delegate, change external services, publish, send, delete or change credentials. Stop and report any need for additional access.",
      assignment.outputs?.length?"Only edit the declared output files. Preserve existing changes.":"Read-only. Return concrete evidence and any blockers. Do not modify files."]:[]),
    ...(assignment.reviewRole==="review" ? ["Independently check the supplied work against its acceptance criteria. Do not change files or repeat external actions. Only if all criteria pass, begin with Review passed on its own line, then give supporting evidence. Otherwise explain what is unresolved."] : []),
    ...(assignment.execution?.workspace ? ["Before each write, read the current file. Preserve edits from other applications. If the content changes unexpectedly, stop and report a conflict. Never overwrite a concurrent edit."] : []),
    ...(assignment.execution?.lesson ? [assignment.execution.lesson] : []),
    ...(assignment.reviewRole==="review" && assignment.execution?.audit ? [reviewPrompt(findingKeys(goal.portions,assignment.dependsOn??[]))]
      : assignment.reviewRole==="review" && assignment.execution ? ["Provide one separate line per assignment beginning with its #number followed by a concrete finding for every criterion. If you cannot inspect the evidence, report the limitation instead of passing the review."] : []),
    assignment.instructions,
    ...(assignment.criteria?.length ? ["Acceptance criteria", ...assignment.criteria] : []),
    ...(assignment.outputs?.length ? ["Required file changes", ...assignment.outputs] : []),
    ...(assignment.proof ? [proofBrief(assignment.proof)] : []),
    ...dependencies.flatMap(p=>[p.title, ...(p.criteria??[]), ...(p.outputs??[])].length>1 ? ["Check "+p.title+" against "+[...(p.criteria??[]),...(p.outputs??[])].join(", ")] : []),
    ...(desktopRouting ? [sharedEvidence(goal.portions,assignment.dependsOn??[])] : dependencies.map((part,i) => (assignment.execution ? "#"+((assignment.dependsOn?.[i]??0)+1)+" " : "") + `Result from ${part.agentName} for "${part.title}":\n${part.result ?? ""}`)),
  ].filter(Boolean).join("\n\n");
  const replacement = Boolean(assignment.previousAssignments?.length);
  if (replacement && !assignment.startedTaskId && (yield* taskRuns.activeAgentIds()).includes(assignment.agentId)) return;
  const prepared = yield* goals.whileAssigned(goal.goalTaskId, assignment.assignmentId!, prepareAgentAssignment({
    ...(replacement || plan ? { skipCopy: true } : {}),
    command: { cmd: "agent", op: "task", agent: assignment.sourceAgentId ?? assignment.agentId, title: assignment.title, detail, parent_task_id: goal.goalTaskId },
    assignmentKey: assignment.assignmentId!, projectId: manager.projectId, ...(sendCommand ? { sendCommand } : {}),
  }),plan);
  if (prepared === null) return;
  if (!("called" in prepared)) return yield* attention(goal, assignment, prepared.text);
  const { called } = prepared;
  if(plan && (called.team.length || called.agentId!==assignment.agentId))return yield* attention(goal,assignment,"Choose a specialist without a nested team for this supervised milestone.");
  const coordinated=desktopRouting && !plan && goal.portions.some(p=>p.correctionOwner!==undefined &&
    goal.portions[p.correctionOwner]?.assignmentId===assignment.assignmentId) && dependencies.some(p=>p.consultation==="design");
  if(coordinated){
    if(called.team.length)return yield* attention(goal,assignment,"Choose a single implementation owner for the coordinated review.");
    selected=runtime ? yield* withTeamRuntime(runtime,writerModel(manager,assignment,called.model)).pipe(Effect.orElseSucceed(()=>undefined)) : undefined;
    if(!selected)return yield* attention(goal,assignment,"No eligible implementation model. Check project access and approved provider routing.");
  }
  const queued: GoalPortion = {
    ...assignment, checkAfter:undefined, queueReason: undefined, dispatchError:undefined, sourceAgentId: assignment.sourceAgentId ?? assignment.agentId,
    agentId: called.agentId, agentName: called.agentName, dispatchState: "queued", startedTaskId: called.taskId,
  };
  const conflict=reviewBlock(queued,dependencies);
  if(conflict) return yield* attention(goal,assignment,conflict);
  if (assignment.dispatchState !== "queued" || assignment.startedTaskId !== called.taskId) {
    if (!(yield* goals.updateAssignment(goal.goalTaskId, queued))) return;
  }
  // A nested manager receives its ordinary goal from its first turn.
  if (called.team.length) {
    yield* goals.create({ goalTaskId: called.taskId, managerAgentId: called.agentId, managerThreadId: Goals.PENDING_THREAD, starterThreadId: manager.id });
  }
  const notes = yield* notesBlock(manager.projectId);
  const guide = yield* guideBlock(yield* SqlClient.SqlClient, manager.projectId);
  const prompt = agentRunPrompt({ agentName: called.agentName, soul: called.soul, title: assignment.title, instructions: detail, manager: called.manager, team: called.team }) + (guide && `\n\n${guide}`) + notes +
    (isBotGoal(goal) ? yield* unseenRule(yield* SqlClient.SqlClient, goal.goalTaskId) : "");
  const id = TaskRunId.make(`goal-assignment:${assignment.assignmentId}`);
  const git = yield* Effect.serviceOption(GitWorkflowService);
  const canUseWorktree = manager.branch || project.value.repositoryIdentity ||
    (Option.isSome(git) && (yield* git.value.repositoryRoot(project.value.workspaceRoot).pipe(Effect.orElseSucceed(() => null))));
  const base = !plan && canUseWorktree
    ? desktopRouting
      ? yield* Effect.promise(() => isolationBase(manager.worktreePath ?? project.value.workspaceRoot))
      : manager.branch ?? "HEAD"
    : undefined;
  if (desktopRouting && queued.execution?.workspace && queued.outputs?.length) {
    const current = yield* Effect.promise(()=>checkpoint(project.value.workspaceRoot,queued.outputs!));
    if (!current) return;
    const changed = changedOutputs(goal,queued,current);
    if (changed.length) {
      const held = holdForReview(queued,current,changed);
      return yield* attention(goal,held,held.dispatchError!);
    }
  }
  const attempt = yield* goals.whileAssigned(goal.goalTaskId, assignment.assignmentId!, taskRuns.start({
    taskId: called.taskId, projectId: manager.projectId, agentId: called.agentId, title: assignment.title,
    taskBrief: [assignment.instructions,...(assignment.criteria??[])].join("\n"), prompt, callerThreadId: manager.id, runtimeMode: plan?"approval-required":manager.runtimeMode, interactionMode: plan&&!assignment.outputs?.length?"plan":manager.interactionMode,
    ...(plan&&!assignment.outputs?.length?{readOnly:true}:{}),
    modelSelection: selected??resolveDelegatedModelSelection(manager.modelSelection, called.model),
    // Independent writers use distinct checkouts where possible. Non-repository projects retain the shared writer guard.
    ...(base ? { workspaceStrategy: {
      type: "worktree" as const, baseRef: TrimmedNonEmptyString.make(base), ...(desktopRouting ? {startFromOrigin: false} : {}),
    } } : desktopRouting && !plan && manager.worktreePath ? { workspaceStrategy: {
      type: "existing_worktree" as const, worktreePath: TrimmedNonEmptyString.make(manager.worktreePath),
    } } : {}),
  }, { assignmentId: id, inheritedModel: !plan && !coordinated && !called.model }).pipe(Effect.result),plan,{part:queued,characters:prompt.length,accepted:outcome=>outcome._tag==="Success"});
  if (attempt === null) return;
  if (attempt._tag === "Failure") {
    const queueReason = attempt.failure.reason;
    if (queueReason === "concurrency_limit" || queueReason === "workspace_busy") {
      const providerWait=desktopRouting && attempt.failure.message.startsWith("Provider limit reached.");
      if (providerWait || assignment.queueReason !== queueReason || assignment.startedTaskId !== called.taskId || assignment.dispatchError!==attempt.failure.message) {
        yield* goals.updateAssignment(goal.goalTaskId, { ...queued, queueReason, dispatchError:attempt.failure.message, ...(providerWait?{checkAfter:DateTime.formatIso(DateTime.makeUnsafe(now+60000))}:{}) });
      }
      return;
    }
    if (called.team.length && (yield* goals.get(called.taskId))?.managerThreadId === Goals.PENDING_THREAD) yield* goals.remove(called.taskId);
    return yield* attention(goal, queued, attempt.failure.message);
  }
  const run = attempt.success.run;
  if (called.team.length) yield* goals.attachThread(called.taskId, run.threadId);
  yield* goals.updateAssignment(goal.goalTaskId, { ...queued, dispatchState: "running", ...(queued.execution?{execution:snapshot(queued,run,selected?{provider:selected.instanceId,model:selected.model}:{})}:{}) });
  yield* goals.haltIfStopped(goal.goalTaskId, run.projectId, run.threadId);
});

const checkRun = Effect.fn("GoalScheduler.checkRun")(function* (goal: Goal, assignment: GoalPortion) {
  if (!assignment.startedTaskId) {
    if (assignment.dispatchState === "running") {
      yield* attention(goal, assignment, "The assignment has no linked task. Check the handoff before retrying.");
    }
    return;
  }
  const goals = yield* Goals.GoalService;
  const runs = yield* TaskRuns.TaskRunService;
  const threads = yield* Threads.ThreadManagementService;
  const { runs: [run] } = yield* runs.list({ taskId: assignment.startedTaskId, history: { limit: 1 } });
  if (!run?.history) {
    if (assignment.dispatchState === "running") {
      yield* attention(goal, assignment, "Run history is missing. Verify the original work before retrying.");
    }
    return;
  }
  const status = run.history.status;
  const plan=goal.portions[0]?.supervision;
  if(plan && run.projectId!==plan.project)return yield* attention(goal,assignment,"Project changed. Check the original run before resuming.");
  if (assignment.execution && (run.agentId!==assignment.agentId || run.taskId!==assignment.startedTaskId)) {
    if (assignment.dispatchState!=="needs_attention") yield* attention(goal,assignment,"The assignment owner changed. Confirm the current owner before continuing.");
    return;
  }
  if (assignment.dispatchState === "needs_attention" && (assignment.lastRunId ?? null) === run.history.runtimeId) return;
  if (desktopRouting && assignment.dispatchState==="needs_attention" && !assignment.execution &&
      run.history.runtimeId && run.agentId===assignment.agentId && run.taskId===assignment.startedTaskId &&
      status!=="failed" && status!=="cancelled" && status!=="interrupted") {
    assignment={...assignment,execution:{audit:true,resumed:true}};
  }
  if (!run.history.available) return yield* attention(goal, assignment, "The assignment chat is unavailable. Choose how to continue.", run);
  if (status === "completed") {
    const shell = yield* threads.getThreadShell(run.threadId);
    if (!shell || shell.archivedAt || shell.deletedAt) return yield* attention(goal, assignment, "The assignment chat is unavailable. Choose how to continue.", run);
    // A manager's first turn often just submits a split. Its assignment is done once it answers its children's results.
    const nested = yield* goals.get(assignment.startedTaskId!);
    let resultRunIds = run.history.runtimeIds;
    if (nested && nested.portions.some((part) => part.assignmentId)) {
      if (nested.portions.some((part) => part.dispatchState !== "completed" || !part.notified)) return;
      const message = yield* threads.getThreadRecords(run.threadId, ["messages"], {
        messageIds: [MessageId.make(`goal-final:${nested.portions[0]!.assignmentId}`)],
      });
      const finalRun = message.messages[0]?.runId;
      if (!finalRun) return;
      const terminal = yield* threads.getThreadRecords(run.threadId, ["runs"], { runIds: [finalRun] });
      if (terminal.runs[0]?.status !== "completed") {
        if (["failed", "cancelled", "interrupted"].includes(terminal.runs[0]?.status ?? "")) {
          yield* attention(goal, assignment, "The manager could not return the combined result", run);
        }
        return;
      }
      resultRunIds = [finalRun];
    }
    if(assignment.execution && (!resultRunIds.length || !run.history.runtimeId)) return yield* attention(goal,assignment,"The assignment has no verifiable run. Inspect its history before continuing.",run);
    const records = yield* threads.getThreadRecords(run.threadId, ["messages", "turnItems"], {
      messageRoles: ["assistant"], messageRunIds: resultRunIds, ...(desktopRouting && assignment.execution ? {} : {turnItemTypes: desktopRouting ? ["assistant_message","command_execution","file_change"] as const : ["assistant_message"] as const}), turnItemRunIds: resultRunIds,
    });
    const required = [...new Set([...(run.skillContext?.requiredChecks ?? []), ...requiredChecks(assignment.instructions, ...(assignment.criteria??[]))])];
    const seen = records.turnItems.filter(item=>item.runId && resultRunIds.includes(item.runId));
    const latest = desktopRouting ? yield* Effect.promise(() => verificationFor(run.history?.checkout ?? null,seen,required)) : undefined;
    // Workers of one job can share a folder. A change of another worker does not stop a part whose own check passed.
    const observed = latest && assignment.proof && changedByOthers(latest, seen) ? { ...latest, label: "Reported done" as const, blocked: false } : latest;
    if (!assignment.execution && observed?.blocked) return yield* attention(goal,assignment,observed.detail,run);
    let result = assignmentResult(records.messages, records.turnItems, run,
      assignment.execution?.audit && assignment.reviewRole==="review" ? 32000 : MAX_RESULT_LENGTH);
    if(!assignment.execution && assignment.reviewRole==="review" && (!reviewPassed(result) || records.turnItems.some(item=>item.type==="file_change"))) {
      return yield* attention(goal,assignment,"Independent review did not pass cleanly. Inspect the reviewer’s evidence before continuing.",run);
    }
    if (desktopRouting && result && run.recovered && run.id.startsWith("task-run-recovery:")) {
      // The provider may have lost its transcript. Preserve the visible draft
      // alongside the continuation so the lead does not receive only the tail.
      const source = RunId.make(run.id.slice("task-run-recovery:".length));
      const prior = yield* threads.getThreadRecords(run.threadId, ["turnItems"], {
        turnItemRunIds: [source], turnItemTypes: ["assistant_message"],
      });
      const draft = prior.turnItems.findLast(item =>
        item.type === "assistant_message" && item.phase === "final_answer" && item.runId === source);
      if (draft?.type === "assistant_message" && draft.text.trim() && !result.startsWith(draft.text.trim())) {
        const prefix = draft.text.trim();
        const next = result.match(/^(\d+)[.)]\s/);
        const lines = prefix.split("\n");
        if (next && lines.at(-1)?.startsWith(next[0])) lines.pop();
        const last = lines.at(-1)?.match(/^(\d+)[.)]\s/);
        const combined = next && last && Number(next[1]) === Number(last[1]) + 1
          ? lines.join("\n") + "\n" + result
          : "Draft before interruption (may be incomplete)\n" + prefix + "\n\nRecovered response\n" + result;
        result = combined.length <= MAX_RESULT_LENGTH ? combined :
          combined.slice(0,1800) + "\n[Excerpt. Full draft and reply in " + run.threadId + "]\n" + combined.slice(-1800);
      }
    }
    if (desktopRouting && assignment.execution) {
      if (assignment.outputs?.length && run.history.checkout) {
        const reason=yield* Effect.promise(()=>workspaceHold(run.history!.checkout!,false));
        if (reason) {
          if (assignment.dispatchError!==reason) yield* goals.updateAssignment(goal.goalTaskId,{...assignment,dispatchError:reason});
          return;
        }
      }
      const items=records.turnItems.filter(item=>item.runId && resultRunIds.includes(item.runId));
      const {files,missing}=yield* Effect.promise(()=>fileEvidence(run.history?.checkout??null,assignment.outputs??[],items,assignment.execution?.correction ? assignment.execution.files : []));
      const auditing=assignment.execution.audit;
      const values = auditing && assignment.outputs?.length
        ? yield* Effect.promise(()=>fingerprints(run.history?.checkout??null,assignment.outputs!)) : undefined;
      const outputWorkspace=values&&run.history.checkout?yield* Effect.promise(()=>workspaceStamp(run.history!.checkout!)):undefined;
      const invalid = values ? invalidOutputs(assignment,values) : [];
      const gaps = [...new Set([...missing,...invalid])];
      const keys = findingKeys(goal.portions,assignment.dependsOn??[]);
      const review = auditing && assignment.reviewRole==="review";
      const assessment=workCheck(assignment,items,result,gaps,observed);
      const drift = values ? recoveryConflict(assignment,values,files) : [];
      let issue=drift.length ? "Unattributed output changes · "+drift.slice(0,5).join(", ")+". Inspect saved work before continuing." : assessment.error;
      if (!issue && review && !reviewFindings(result??"",keys))
        issue="Independent review needs distinct passing findings for each criterion and output.";
      if (!issue && auditing && review) {
        const checked = yield* recheck(goal,runs,assignment.dependsOn);
        if (checked && typeof checked!=="string") {
          if (assignment.dispatchError!==checked.hold) yield* goals.updateAssignment(goal.goalTaskId,{...assignment,dispatchError:checked.hold});
          return;
        }
        issue=checked ?? undefined;
      }
      const tokens=yield* usageFor(run,!!plan).pipe(Effect.orElseSucceed(()=>undefined));
      const accounted=tokens===undefined ? undefined : tokens+(assignment.execution.correction || (plan && assignment.previousAssignments?.length) ? assignment.execution.tokens??0 : 0);
      if(plan && unexpectedChanges(run.history.checkout??null,assignment.outputs??[],items))issue="A change outside the approved outputs was reported. Review the project before continuing.";
      const execution=snapshot(assignment,run,{files,missing:gaps,provider:shell.providerInstanceId,model:shell.modelSelection?.model,tokens:accounted,
        fingerprints:values,outputWorkspace,checkpoint:auditing?DateTime.formatIso(yield* DateTime.now):undefined,
        checkedCriteria:review && !issue ? keys.length : undefined,
        evidence:issue?"failed":assessment.evidence??"failed",decision:undefined,paused:false});
      if (issue) {
        const source=run.history.runtimeId;
        const incompleteReview=!issue.includes("is stale") && assignment.reviewRole==="review" && reviewPassed(result) && !records.turnItems.some(item=>item.type==="file_change");
        if ((!plan||(!issue.startsWith("A change outside") && !supervisionHold({...goal,portions:goal.portions.map(p=>p.assignmentId===assignment.assignmentId?{...assignment,dispatchState:"completed",execution}:p)},DateTime.toEpochMillis(yield* DateTime.now)) && plan.stage==="expanded")) && !drift.length && source && run.history.checkout && !nested && !invalid.some(p=>!missing.includes(p)) && (!assignment.reviewRole || incompleteReview) && mayCorrect(assignment,run,items,missing)) {
          const feedback=incompleteReview
            ? "Recheck the original requirements using only existing evidence. Do not edit or repeat actions. If a criterion cannot be verified, state that it remains unresolved. Only for a fully supported pass, start with Review passed and provide a separate concrete finding on each line beginning with "+(assignment.dependsOn??[]).map(i=>"#"+(i+1)).join(", ")+"."+(review ? "\n"+reviewPrompt(keys) : "")
            : ["Complete only missing deliverables from your original assignment. Keep all existing constraints, including restrictions on tools or tests. Inspect each path first, preserve completed work, never repeat external actions. If uncertain, stop and report what needs review.",
            "Missing evidence for "+missing.join(", "), ...(assignment.criteria??[])].join("\n");
          if(feedback.length<=8000) {
            const retry=yield* goals.whileAssigned(goal.goalTaskId,assignment.assignmentId!,runs.requestChanges({
              runId:run.id,requestId:MessageId.make("goal-correct:"+source),checkout:run.history.checkout,branch:run.history.branch,
              taskTitle:assignment.title,feedback,
            },{automaticRecovery:true,correctionSource:source}).pipe(Effect.result),plan,{part:{...assignment,execution},characters:feedback.length,accepted:outcome=>outcome._tag==="Success"});
            if (!retry) return;
            if (retry._tag==="Success") {
              yield* goals.updateAssignment(goal.goalTaskId,{...assignment,dispatchState:"running",lastRunId:source,dispatchError:undefined,
                execution:{...execution,finished:undefined,correction:source}});
              return;
            }
            if (retry.failure.reason==="workspace_busy" || retry.failure.reason==="concurrency_limit") return;
            return yield* attention(goal,{...assignment,execution},issue+" "+retry.failure.message,run);
          }
        }
        return yield* attention(goal,{...assignment,execution},issue,run);
      }
      if(values&&outputWorkspace&&run.history.checkout){
        const map=yield* Effect.promise(()=>projectMap(run.history!.checkout!));
        if(map.stamp!==outputWorkspace&&(!map.unavailable||assignment.execution.sources?.length))return yield* attention(goal,{...assignment,execution},map.unavailable??"Checkout changed during verification.",run);
        const changed=assignment.execution.workspace===map.stamp?assignment.execution.sources?.flatMap(s=>staleInputs(map,s).filter(path=>!assignment.outputs?.includes(path)))??[]:[];
        if(changed.length)return yield* attention(goal,{...assignment,execution},"Source changed during work · "+changed.slice(0,5).join(", ")+". Review the result against current inputs.",run);
        assignment={...assignment,execution:{...execution,sources:map.unavailable?undefined:teamSources(map,assignment,goal.portions)}};
      }else assignment={...assignment,execution};
    }
    if (!result) return yield* attention(goal, assignment, "The assignment finished without a result. Review its chat before continuing.", run);
    const { dispatchError: _previousError, ...finished } = assignment;
    // A missing proof does not stop the job. The part says "No proof" and the bot must tell the owner.
    const proved = yield* findProof(assignment, run, seen);
    const next: GoalPortion = { ...finished, proved, dispatchState: "completed", result, notified: false, ...(run.history.runtimeId ? { lastRunId: run.history.runtimeId } : {}) };
    if (yield* goals.updateAssignment(goal.goalTaskId, next)) yield* deliver(goal, next);
    return;
  }
  if (desktopRouting && assignment.execution?.audit && assignment.outputs?.length && run.history.checkout &&
      run.history.runtimeIds.length && assignment.dispatchState==="running") {
    const stamp = DateTime.formatIso(yield* DateTime.now);
    const prior = assignment.execution.checkpoint;
    const terminal = ["failed","interrupted","cancelled"].includes(status??"");
    if ((!prior || Date.parse(stamp)-Date.parse(prior)>=30000 || (terminal && !assignment.execution.finished)) &&
        !(yield* Effect.promise(()=>workspaceHold(run.history!.checkout!,false)))) {
      const ids = run.history.runtimeIds;
      const records = yield* threads.getThreadRecords(run.threadId,["turnItems"],{
        turnItemRunIds:ids,turnItemTypes:["file_change"],
      });
      const {files} = yield* Effect.promise(()=>fileEvidence(run.history!.checkout,assignment.outputs!,
        records.turnItems.filter(i=>i.runId && ids.includes(i.runId))));
      const values = yield* Effect.promise(()=>fingerprints(run.history!.checkout,assignment.outputs!));
      assignment = {...assignment,execution:snapshot(assignment,run,{checkpoint:stamp,files,fingerprints:values})};
      if (!(yield* goals.updateAssignment(goal.goalTaskId,assignment))) return;
    }
  }
  if (status === "failed" || status === "interrupted" || status === "cancelled") {
    if (status!=="cancelled" && assignment.execution?.audit && assignment.outputs?.length && run.history.checkout) {
      const hold = yield* Effect.promise(()=>workspaceHold(run.history!.checkout!));
      if (hold) {
        if(assignment.dispatchError!==hold) yield* goals.updateAssignment(goal.goalTaskId,{...assignment,dispatchError:hold});
        return;
      }
      const current = yield* Effect.promise(()=>fingerprints(run.history!.checkout,assignment.outputs!));
      const drift = recoveryConflict(assignment,current,assignment.execution.files??[]);
      if (drift.length) return yield* attention(goal,assignment,"Unattributed output changes · "+drift.slice(0,5).join(", ")+". Inspect saved work before resuming.",run);
    }
    if(plan){
      const tokens=yield* usageFor(run,true).pipe(Effect.orElseSucceed(()=>undefined));
      const failed={...assignment,execution:snapshot(assignment,run,{tokens,tokenGap:tokens===undefined || assignment.execution?.tokenGap})};
      const hold=supervisionHold({...goal,portions:goal.portions.map(p=>p.assignmentId===assignment.assignmentId?failed:p)},DateTime.toEpochMillis(yield* DateTime.now));
      if(status==="cancelled")return yield* attention(goal,failed,"The assignment was stopped",run);
      if(hold){
        if(plan.paused)return;
        if(assignment.dispatchError!==hold)yield* goals.updateAssignment(goal.goalTaskId,{...failed,dispatchError:hold});
        return;
      }
      const manager=yield* threads.getThreadShell(goal.managerThreadId);
      if(!manager)return;
      const project=yield* (yield* ProjectService).getById(manager.projectId);
      if(Option.isNone(project)||project.value.deletedAt)return;
      const access=yield* assignmentAccess(plan,failed,manager,project.value.workspaceRoot,DateTime.toEpochMillis(yield* DateTime.now));
      if("issue" in access){
        if(assignment.dispatchError!==access.issue)yield* goals.updateAssignment(goal.goalTaskId,{...failed,dispatchError:access.issue});
        return;
      }
      assignment=failed;
    }
    const recovery = yield* goals.whileAssigned(goal.goalTaskId, assignment.assignmentId!, recoverTeamPortion({
      run, agentId: assignment.agentId, title: assignment.title, instructions: assignment.instructions,
    }),plan,{part:assignment,characters:assignment.instructions.length,accepted:outcome=>outcome.status==="resuming"});
    if (recovery === null) return;
    if (recovery.status === "waiting_provider") {
      const dispatchError = "Waiting for the original provider. "+(recovery.nextCheck ? "Next health check after "+DateTime.formatIso(DateTime.makeUnsafe(recovery.nextCheck))+"." : "Orbit will check again automatically.");
      if (assignment.dispatchError !== dispatchError)
        yield* goals.updateAssignment(goal.goalTaskId, { ...assignment, dispatchError });
      return;
    }
    if (recovery.status === "resuming" && (assignment.dispatchError?.startsWith("Waiting for the original provider") || assignment.execution && !assignment.execution.resumed)) {
      const {dispatchError: _waiting, ...resumed} = assignment;
      yield* goals.updateAssignment(goal.goalTaskId, assignment.execution ? {...resumed,execution:{...assignment.execution,resumed:true}} : resumed);
    }
    if (recovery.status === "needs_attention") {
      if (desktopRouting && assignment.execution && assignment.automaticAgent &&
        recovery.reason.startsWith("The assignment failed. Check the provider response")) {
        const manager=yield* threads.getThreadShell(goal.managerThreadId);
        if (manager && (yield* rebalance(goal,assignment,manager,run))) return;
      }
      return yield* attention(goal, assignment, recovery.reason, run);
    }
    if (recovery.status === "stopped") return yield* attention(goal, assignment, "The assignment was stopped", run);
    return;
  }
  if (desktopRouting && assignment.execution && assignment.dispatchState==="running" && run.history.runtimeId && run.history.runtimeId===assignment.lastRunId) {
    const thread=yield* threads.getThreadShell(run.threadId);
    if (thread && thread.latestRunId===run.history.runtimeId && thread.updatedAt) {
      const last=DateTime.formatIso(thread.updatedAt);
      const before=assignment.execution.lastActivity;
      if (!before || Date.parse(last)-Date.parse(before)>=60000) {
        yield* goals.updateAssignment(goal.goalTaskId,{...assignment,execution:{...assignment.execution,lastActivity:last}});
      }
    }
  }
  if (desktopRouting && assignment.execution && assignment.dispatchState==="running" && run.history.runtimeId && run.history.runtimeId!==assignment.lastRunId) {
    yield* goals.updateAssignment(goal.goalTaskId,{...assignment,lastRunId:run.history.runtimeId,dispatchError:undefined,
      execution:snapshot(assignment,run,{decision:undefined,paused:false})});
    return;
  }
  if (assignment.dispatchState === "needs_attention" && run.history.runtimeId && assignment.lastRunId !== run.history.runtimeId) {
    const { dispatchError: _previousError, ...resumed } = assignment;
    yield* goals.updateAssignment(goal.goalTaskId, { ...resumed, ...(assignment.execution?{execution:snapshot(assignment,run,{paused:false,decision:undefined})}:{}), dispatchState: "running", lastRunId: run.history.runtimeId, notified: false });
  }
});

export const sweep = Effect.fn("GoalScheduler.sweep")(function* (sendCommand?: typeof sendComputerCommand,runtime?:TeamRuntime) {
  const goals = yield* Goals.GoalService;
  const threads = yield* Threads.ThreadManagementService;
  const pending = yield* goals.scheduled();
  if(desktopRouting&&!pending.some(g=>g.portions.some(p=>p.dispatchState==="running"||p.dispatchState==="queued"))&&goals.refreshEvidence)yield* goals.refreshEvidence().pipe(Effect.ignoreCause());
  for (const goal of pending) {
    const manager = yield* threads.getThreadShell(goal.managerThreadId);
    if (!manager || manager.archivedAt || manager.deletedAt) continue;
    for (const assignment of desktopRouting?sweepOrder(goal):goal.portions) {
      if (!assignment.assignmentId) continue;
      const work = Effect.gen(function* () {
        const fresh = yield* goals.get(goal.goalTaskId);
        if (fresh?.status !== "approved") return;
        const current = fresh.portions.find((part) => part.assignmentId === assignment.assignmentId);
        if (!current || consulting(current.assignmentId!)) return;
        // Reconcile the agent before retrying a failed handoff. A disconnected
        // manager must not freeze a recovered assignment or get stale requests.
        if (current.dispatchState === "needs_attention") {
          yield* checkRun(fresh, current);
          const latest = yield* goals.get(goal.goalTaskId);
          const pending = latest?.portions.find((part) => part.assignmentId === current.assignmentId);
          if (latest?.status !== "approved" || pending?.dispatchState !== "needs_attention" ||
              pending.lastRunId !== current.lastRunId) return;
          if (!pending.notified) return yield* deliver(latest, pending);
          // The manager already knows. A project bot that starts later still helps.
          const bot = desktopRouting ? yield* projectBot(latest, pending) : null;
          if (bot !== null && bot !== "working" && bot !== pending.dispatchError)
            yield* goals.updateAssignment(goal.goalTaskId, { ...pending, dispatchError: bot });
        } else if (current.dispatchState === "completed") {
          if (!current.notified) yield* deliver(fresh, current);
        } else if (current.dispatchState === "running") {
          if(current.execution?.assessment?.state==="pending" && !current.startedTaskId){
            return yield* attention(fresh,{...current,execution:{...current.execution,tokenGap:true,
              evidence:"failed",assessment:{...current.execution.assessment,state:"blocked"}}},
              "The isolated review was interrupted. Inspect the last evidence before requesting another review.");
          }
          yield* checkRun(fresh, current);
        } else {
          yield* withAssignmentLaunchLock(launch(fresh, current, manager, sendCommand,runtime));
        }
      });
      // One unavailable provider or project must not prevent other ready work from starting.
      yield* work.pipe(Effect.catch((error) => Effect.logWarning("Goal assignment reconciliation failed", { assignmentId: assignment.assignmentId, error })));
    }
  }
});

export const layer = Layer.effectDiscard(Effect.gen(function* () {
  const scheduler = yield* Scheduler.Scheduler;
  if (desktopRouting) yield* startMacMonitor();
  if (desktopRouting) yield* installJournal().pipe(Effect.catch(()=>Effect.logWarning("Mac process history unavailable")));
  const runtime=desktopRouting ? yield* teamRuntime : undefined;
  yield* scheduler.register("goal-assignments", sweep(undefined,runtime));
  yield* scheduler.register("bot-notes", saveBotNotes());
  if (desktopRouting) {
    yield* scheduler.register("improver-review", lessonSweep());
    yield* scheduler.register("inbox-review", inboxSweep());
  }
}));
