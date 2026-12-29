import { requestLanding } from "../../components/chat/chatNavigation";
import { scopedThreadKey } from "@orbit/client-runtime/environment";
import {MacReviewAction} from "../../components/chat/MacReviewAction";
import {macDesktop} from "../../lib/macDefaults";
import {threadKey} from "@orbit/client-runtime/state/entities";
import {useHiddenThreadKeys} from "../../state/entities";
import { useRecoveryCommands } from "../voice/useRecoveryCommands";
import { useVoiceActions } from "../voice/voiceActions";
import { scopeProjectRef, scopeThreadRef } from "@orbit/client-runtime/environment";
import { AuthOrchestrationOperateScope, AuthSourceControlWriteScope, type EnvironmentId, type TaskRun, type ThreadId } from "@orbit/contracts";
import { taskEvidenceItems } from "@orbit/shared/runEvidence";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { FileCheck2Icon } from "lucide-react";
import { useCallback, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { useEnvironment, usePrimaryEnvironmentId } from "../../state/environments";
import { readProject, readThreadShell, useProject, useThreadShell, useThreadVisibleTurnItems } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { useOrbitApi, useOrbitQuery, type OrbitApi } from "../api";
import { Modal } from "../helpers/Modal";
import { TaskRunReview } from "../helpers/TaskRunReview";
import { holdsForSplit, pendingGoalStatus } from "../helpers/goalModel";
import { runView } from "../helpers/taskRun";
import { useTaskRunRevision } from "../helpers/useTaskRunRevision";
import { ErrorLine, StatusDot } from "../ui";
import { lastRunStep } from "./lastRunStep";

export function ChatRunReview({ environmentId, threadId }: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const query = useEnvironmentQuery(serverEnvironment.taskRuns({ environmentId, input: {} }));
  const requestedRun = useSearch({ strict: false, select: (search) => search.run });
  const runs = query.data?.runs;
  const latest = runs?.find((item) => item.threadId === threadId);
  const requested = requestedRun ? runs?.find((item) => item.threadId === threadId && item.id === requestedRun) : undefined;
  const run = requested ?? latest;
  if (!runs || !run) return null;
  return <RunReview key={JSON.stringify([environmentId, run.threadId, requested?.id ?? run.taskId])} environmentId={environmentId}
    run={run} runs={runs} refresh={query.refresh} initialOpen={requested !== undefined} olderRow={run.id !== latest?.id} />;
}

function RunReview({ environmentId, run, runs, refresh, initialOpen, olderRow }: {
  readonly environmentId: EnvironmentId;
  readonly run: TaskRun;
  readonly runs: ReadonlyArray<TaskRun>;
  readonly refresh: () => void;
  readonly initialOpen: boolean;
  readonly olderRow: boolean;
}) {
  const primary = environmentId === usePrimaryEnvironmentId();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canWriteGit = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const environment = useEnvironment(environmentId);
  const api = useOrbitApi();
  const taskId = run.taskId;
  const loadTask = useCallback((client: OrbitApi) => primary ? client.tasks.get(taskId) : Promise.resolve(null), [primary, taskId]);
  const taskQuery = useOrbitQuery(primary ? ["tasks"] : [], loadTask);
  const task = taskQuery.data;
  const goals = useEnvironmentQuery(primary ? serverEnvironment.goals({ environmentId, input: {} }) : null);
  const hidden = useHiddenThreadKeys();
  const sourceRef=run.originThreadId?scopeThreadRef(environmentId,run.originThreadId):null;
  const parent=useThreadShell(sourceRef);
  const origin=sourceRef&&parent&&parent.projectId===run.projectId&&parent.id!==run.threadId&&!parent.deletedAt&&!parent.archivedAt&&!hidden.has(threadKey(sourceRef))?parent:null;
  const project = useProject(scopeProjectRef(environmentId, run.projectId));
  const shell = useThreadShell(scopeThreadRef(environmentId, run.threadId));
  const history = useEnvironmentQuery(initialOpen ? serverEnvironment.taskRuns({
    environmentId, input: { history: { runId: run.id, limit: 1 } },
  }) : null).data?.runs[0]?.history;
  const earlier = olderRow || (history?.runtimeId != null && shell?.source.latestRunId != null && history.runtimeId !== shell.source.latestRunId);
  const title = history?.title ?? run.skillContext?.title ?? task?.title ?? shell?.title ?? "Task run";
  const checkout = shell?.projectId === run.projectId ? shell.worktreePath ?? project?.workspaceRoot : null;
  const latestForTask = runs.find((item) => item.taskId === taskId);
  const isLatest = !earlier && latestForTask?.id === run.id;
  const view = earlier ? runView(history?.status ?? undefined, false)
    : runView(shell?.source.status, shell !== null && (shell.hasPendingApprovals || shell.hasPendingUserInput));
  const { revisionPending, requestChanges } = useTaskRunRevision(environmentId, run, title, refresh);
  const active = !earlier && (revisionPending || view.active);
  const goal = goals.data?.goals.find(item => item.goalTaskId === taskId);
  const splitPending = holdsForSplit(goal);
  const pendingTeam = pendingGoalStatus(goal);
  const stoppedPart = goal?.status === "approved" ? goal.portions.find(part => part.dispatchState === "needs_attention") : undefined;
  const historyVerified = !initialOpen || (history?.runtimeId != null && history.runtimeId === shell?.source.latestRunId);
  const canReview = primary && canOperate && task !== null && isLatest && historyVerified && goals.isSuccess && !splitPending && !active;
  const canApprove = canReview && !pendingTeam && task.state === "needs-you" && view.tone === "success";
  const canRequestChanges = canReview && run.agentId !== null &&
    ((task.state === "needs-you" && view.tone === "success") || (task.state === "failed" && view.tone === "danger"));
  const interrupted = shell?.source.status === "interrupted" || shell?.source.status === "cancelled";
  const recoverable = isLatest && (interrupted || shell?.source.status === "failed");
  const recoveryRunId = shell?.source.latestRunId;
  const canRecover = recoverable && canReview && !!checkout && !!recoveryRunId && run.agentId !== null &&
    task.state !== "done" && !run.id.startsWith("workflow-step:");
  const recoveryItems = useThreadVisibleTurnItems(macDesktop || recoverable || initialOpen ? scopeThreadRef(environmentId, run.threadId) : null);
  const evidence = macDesktop || recoverable || initialOpen ? (
    initialOpen ? recoveryItems.filter(({ item }) => item.runId !== null && history?.runtimeIds.includes(item.runId))
      : taskEvidenceItems(recoveryItems, run, runs)
  ) : [];
  const completedStep=lastRunStep(evidence);
  const [open, setOpen] = useState(initialOpen);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [recovering, setRecovering] = useState(false);
  const recoveryLock = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const navigate = useNavigate();
  const readRuns = useAtomQueryRunner(serverEnvironment.taskRuns, { refresh: true, reportFailure: false });

  async function approve() {
    setApprovalError(null);
    try {
      const [currentRuns, currentTask] = await Promise.all([
        readRuns({ environmentId, input: { taskId } }),
        api.tasks.get(taskId),
      ]);
      const thread = readThreadShell(scopeThreadRef(environmentId, run.threadId));
      const currentProject = readProject(scopeProjectRef(environmentId, run.projectId));
      const currentView = runView(thread?.source.status, thread !== null && (thread.hasPendingApprovals || thread.hasPendingUserInput));
      if (currentRuns._tag !== "Success" || currentRuns.value.runs[0]?.id !== run.id ||
          currentTask?.state !== "needs-you" || currentView.active || currentView.tone !== "success" ||
          thread?.projectId !== run.projectId || !checkout || (thread.worktreePath ?? currentProject?.workspaceRoot) !== checkout ||
          thread.branch !== shell?.branch) {
        refresh();
        setApprovalError("This task changed while you were reviewing it. Review its latest run before approving.");
        return;
      }
      await api.helpers.moveTask(taskId, "done");
    } catch (cause) {
      setApprovalError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  const effects = recoveryItems.filter(({item, visibility}) =>
    visibility === "local" && item.runId === recoveryRunId && item.toolNonExecutionKind === undefined &&
    ["command_execution","dynamic_tool","file_change","subagent","mcp_tool_call","computer_use"].includes(item.type) &&
    !item.id.includes(":native-item:workspace-preparation%3A"));
  const verifyActions = (macDesktop && recoveryItems.some(({item}) =>
    item.runId === recoveryRunId && ["command_execution","dynamic_tool","file_change","subagent","mcp_tool_call","computer_use"].includes(item.type) &&
    !item.id.includes(":native-item:workspace-preparation%3A"))) ||
    approvalError?.startsWith("Verify the destination") === true;
  async function recover() {
    if (!canRecover || !checkout || !recoveryRunId || recoveryLock.current) return false;
    recoveryLock.current = true;
    setRecovering(true);
    setApprovalError(null);
    return requestChanges("Resume this interrupted task.", checkout, shell?.branch ?? null, recoveryRunId, recoveryRunId, undefined, verifyActions ? recoveryRunId : undefined)
      .then(() => true).catch((cause: unknown) => {
      setApprovalError(cause instanceof Error ? cause.message : String(cause));
      refresh();
      return false;
    }).finally(() => {
      recoveryLock.current = false;
      setRecovering(false);
    });
  }

  useVoiceActions(open && verifyActions && canRecover ? [{
    phrases:["resume the same agent","retry run","resume run","retry this run","resume this run"],
    run:()=>"Check the destination for the prior action. If it already took effect, say continue after verification. Otherwise leave this paused.",
  }]:[]);
  useRecoveryCommands(open && !verifyActions && canRecover && !recovering ? {
    title, interrupted,
    revision: JSON.stringify([environmentId, run.projectId, taskId, run.agentId, run.threadId,
      run.id, recoveryRunId, checkout, shell?.branch, title, interrupted]),
  } : null, recover);

  const status = revisionPending ? { label: recovering ? "Resuming" : "Continuing run", tone: "live" as const }
    : !isLatest ? { label: "Earlier run", tone: "idle" as const }
    : interrupted ? { label: "Interrupted", tone: "warn" as const }
    : pendingTeam ? pendingTeam
    : canApprove ? { label: "Finished, needs your approval", tone: "warn" as const }
    : view;
  const assignment = isLatest ? goals.data?.goals.flatMap(g=>g.portions).find(part=>
    part.startedTaskId===taskId && part.agentId===run.agentId &&
    (!part.lastRunId || part.lastRunId===recoveryRunId || part.lastRunId===history?.runtimeId)) : undefined;
  const blocked = macDesktop && primary && canOperate && !olderRow && latestForTask?.id===run.id &&
    goals.data?.goals.find(g=>g.status==="approved" && g.portions.some(part=>
      part.startedTaskId===taskId && part.agentId===run.agentId && part.dispatchState==="needs_attention" &&
      part.lastRunId && part.lastRunId!==recoveryRunId));
  const canReturn = blocked && recoveryRunId && checkout && task && task.state!=="done" &&
    !revisionPending && shell?.source.status==="completed" && !shell.hasPendingApprovals && !shell.hasPendingUserInput;
  const pendingDelivery = assignment?.notified === false &&
    (assignment.dispatchState === "completed" || assignment.dispatchState === "needs_attention");
  const deliveryNotice = pendingDelivery ? "Manager delivery pending. Orbit will retry automatically" : null;
  const report = [
    status.label,
    run.recovered ? "Resumed with the same agent in the original chat" : null,
    deliveryNotice ?? (assignment?.notified && assignment.dispatchState === "completed"
      ? "Manager handoff accepted" : null),
    evidence.length ? evidence.length+" loaded events" : "No timeline events loaded",
    assignment?.dispatchError?.startsWith("Waiting for the original provider") || assignment?.dispatchState==="needs_attention" ? assignment.dispatchError : null,
    completedStep && !assignment?.dispatchError?.includes(completedStep) ? "Last completed step "+completedStep : null,
    assignment?.dispatchState==="completed" && assignment.result ? "Returned result · "+assignment.result.slice(0,240) : null,
    latestForTask?.id === run.id && latestForTask.inbox?.runtimeId === history?.runtimeId
      ? latestForTask.inbox?.reason : canApprove ? "Review the result before marking it done" : null
  ].filter(Boolean).map(value => String(value).trim().replace(/\.+$/, "")).join(". ");
  useVoiceActions(macDesktop?[{phrases:["read completion report","read run report","read assignment recovery"],run:()=>title.replace(/\.+$/, "")+". "+report}]:[]);
  const label = active ? "View run" : pendingTeam && !recoverable ? "View lead report" : recoverable ? "Recover run" : "Review run";
  const landAtRequest = () => {
    if (origin && sourceRef && run.originMessageId)
      requestLanding(scopedThreadKey(sourceRef), { message: run.originMessageId });
  };
  useVoiceActions(origin?[{
    phrases:["open assignment source","open originating chat"],
    run:async()=>{
      landAtRequest();
      await navigate({to:"/$environmentId/$threadId",params:{environmentId,threadId:origin.id}});
      return "Source chat. "+origin.title;
    },
  }]:[]);
  useVoiceActions([{
    phrases: ["show me the evidence", "show the evidence", "review run", "open run review"],
    run: () => {
      setOpen(true);
      return [title, status.label, completedStep ? "Last completed step " + completedStep : ""].filter(Boolean).join(". ");
    },
  }]);
  function close() {
    setOpen(false);
    if (initialOpen) {
      void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId: run.threadId }, search: {}, replace: true });
    }
  }
  return (
    <div className="shrink-0 border-b border-border/70 bg-(--field-surface) px-(--workspace-gutter-start) py-1.5" aria-label="Task run">
      <div className="mx-auto flex max-w-(--chat-content-max-width) items-center gap-2">
        <FileCheck2Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium" title={title}>{title}</span>
        <StatusDot label={status.label} tone={status.tone} />
        <Button ref={trigger} size="orbit" variant={canApprove ? "default" : "outline"} onClick={() => setOpen(true)}>{label}</Button>
      </div>
      {stoppedPart?.dispatchError && <p title={stoppedPart.dispatchError} className="mx-auto mt-1 max-w-(--chat-content-max-width) truncate text-xs text-muted-foreground">{stoppedPart.title} · {stoppedPart.dispatchError}</p>}
      {recoverable && completedStep && <p className="mx-auto mt-1 max-w-(--chat-content-max-width) truncate text-xs text-muted-foreground">Last completed step · {completedStep}</p>}
      {open && (
        <Modal variant="drawer" wide title="Task run review" onClose={close} finalFocus={trigger}>
          <div className="space-y-4" data-review-commands={macDesktop ? "run" : undefined}>
            {canReturn && <section className="space-y-2 rounded-xl border p-3 text-sm">
              <strong>Completed follow-up</strong>
              <p>The manager is waiting. Return the latest finished reply in this chat as the assignment result without running it again.</p>
              <MacReviewAction label="Return latest reply" target={title}
                revision={JSON.stringify([environmentId,run.id,run.agentId,recoveryRunId,checkout,shell.branch,blocked.goalTaskId])}
                submit={async()=>{
                  try {
                    await requestChanges("Return the completed follow-up.",checkout,shell.branch,recoveryRunId,undefined,recoveryRunId);
                    close();
                    return "Follow-up linked for delivery.";
                  } catch (cause) {
                    setApprovalError(cause instanceof Error?cause.message:String(cause));
                    return "Could not return the reply. Review the assignment.";
                  }
                }}/>
            </section>}
            <div className="space-y-1">
              <h3 className="text-sm font-semibold [overflow-wrap:anywhere]">{title}</h3>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <StatusDot label={status.label} tone={status.tone} />
                <span>{environment?.label}{(earlier ? history?.branch : shell?.branch) ? ` · ${earlier ? history?.branch : shell?.branch}` : ""}</span>
              </div>
              {macDesktop&&<p className="text-xs text-muted-foreground">{report}</p>}
              {active && <p className="break-all font-mono text-xs text-muted-foreground" aria-label="Run checkout">{checkout ?? "Checkout unavailable"}</p>}
              {run.skillContext?.route && <p className="text-xs text-muted-foreground">
                {run.skillContext.route.model} · {run.skillContext.route.reason}
              </p>}
              {origin&&<Link onClick={event => { if (!event.metaKey && !event.ctrlKey) landAtRequest(); }} className="block truncate text-xs underline underline-offset-4" to="/$environmentId/$threadId" params={{environmentId,threadId:origin.id}}>Source chat · {origin.title}</Link>}
              {task && <Link to="/orbit/work" search={{ tab: "board" }} hash={taskId} className="text-xs underline underline-offset-4">Open task review</Link>}
            </div>
            <ErrorLine>{approvalError ?? (primary ? taskQuery.error?.message : null)}</ErrorLine>
            {!macDesktop && deliveryNotice && <p role="status" className="text-xs text-muted-foreground">{deliveryNotice}</p>}
            {initialOpen && !recoverable && completedStep && (
              <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">Last completed step · {completedStep}</p>
            )}
            {recoverable && !active && (
              <section aria-label="Run recovery" className="space-y-2 rounded-lg border border-border p-3 text-sm">
                <p className="font-medium">Same-agent recovery</p>
                {completedStep && <p className="break-words text-xs">Last completed step · {completedStep}</p>}
                {!!effects.length && <details className="text-xs">
                  <summary className="cursor-pointer">Check {effects.length} previous actions before continuing</summary>
                  <ol className="max-h-40 overflow-auto py-1">
                    {effects.map(({item}) => <li key={item.id} className="flex justify-between gap-2 py-1">
                      <span className="truncate">{item.type === "file_change" ? item.fileName : item.type.replaceAll("_"," ")}</span>
                      <span>{item.status}</span>
                    </li>)}
                  </ol>
                </details>}
                {!macDesktop && <p className="break-words text-muted-foreground">{assignment?.dispatchError ?? completedStep ?? "No timeline events loaded."}</p>}
                {!canRecover && <p className="text-muted-foreground">{!checkout
                  ? "Reconnect the original project checkout to resume."
                  : "Open the latest assignment with access to its task and chat to resume."}</p>}
                {canRecover && verifyActions && recoveryRunId && <div className="space-y-2">
                  <p>Check the destination or receipt first. Continue only if the action already took effect. Orbit will request a written reply only.</p>
                  <MacReviewAction label="Continue after verification" target={title}
                    revision={JSON.stringify([environmentId,run.id,recoveryRunId,checkout,shell?.branch])}
                    submit={async()=>await recover()?"Requested a written continuation.":"Check the recovery panel."}/>
                </div>}
                {canRecover && !verifyActions && <Button size="orbit" disabled={recovering} onClick={() => void recover()}>
                  {recovering ? "Resuming…" : interrupted ? "Resume run" : "Retry run"}
                </Button>}
              </section>
            )}
            {active ? (
              <p role="status" className="text-sm text-muted-foreground">
                {run.recovered || recovering ? "The agent is continuing in this checkout. Review opens when the run finishes." : revisionPending || run.revisesRunId ? "The agent is revising this checkout. Review opens when the run finishes." : "Review opens when the run finishes."}
              </p>
            ) : (
              <TaskRunReview key={run.id} inChat environmentId={environmentId} run={run} runs={runs} failed={view.tone === "danger"} interrupted={interrupted}
                sourceOnly={earlier} history={history}
                taskTitle={title} onApprove={canApprove ? approve : undefined}
                canPublish={canReview && canWriteGit && task.state === "done" && !!run.agentId && shell?.source.status === "completed"}
                onRequestChanges={canRequestChanges ? requestChanges : undefined} />
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
