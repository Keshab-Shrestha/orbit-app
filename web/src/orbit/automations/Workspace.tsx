import { History } from "lucide-react";
import { TimelineButton } from "../automations/ExecutionTimeline";
import { WorkflowStudio } from "./WorkflowStudio";
import { macDesktop } from "../../lib/macDefaults";
import { VoiceConfirmation } from "../voice/confirmation";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { Link, linkOptions, useNavigate } from "@tanstack/react-router";
import { useCallback, useMemo, useState } from "react";

import { useOrbitApi, useOrbitQuery, type OrbitApi, type Workflow } from "../api";
import { Button } from "../../components/ui/button";
import { useEnvironment, usePrimaryEnvironmentId } from "../../state/environments";
import { EmptyState, LoadState } from "../ui";
import { Canvas } from "./Canvas";
import { DetailDrawer } from "./DetailDrawer";
import { EditDrawer } from "./EditDrawer";
import { ListPane } from "./ListPane";
import { RailPane } from "../nav/RailPane";
import { RunStrip, type RunRow } from "./RunStrip";
import { Toolbar } from "./Toolbar";
import { addStep, draftToPatch, layoutFor, type Draft } from "./editorModel";
import type { Point } from "./geometry";
import { agentNameOf, loadAutomations, matchesFilter, type AutomationItem, type AutomationsData, type FilterId } from "./model";
import { useRun } from "./useRun";
import { useTaskRunViews } from "../helpers/useTaskRunViews";
import { groupRuns, nextRunActions, stepStates } from "../workflows/workflowRun";
import { requestRoutineRun } from "../workflows/RoutineRunnerHost";
import { executionStates } from "../../sky/flowState";
import { agentLooks } from "../../sky/teams";

type Drawer = { readonly kind: "none" } | { readonly kind: "edit" } | { readonly kind: "detail"; readonly nodeId: string };
const NO_DRAWER: Drawer = { kind: "none" };

/** Loads the data and shows the list, the canvas and the drawers. "Try again" loads it anew. */
function useWorkflowHistory(workflowId: string | null) {
  const loadHistory = useCallback(
    (client: OrbitApi) => (workflowId ? client.workflows.history(workflowId) : Promise.resolve([])),
    [workflowId],
  );
  return useOrbitQuery(["workflows"], loadHistory);
}

export function AutomationsWorkspace({initial=null}:{initial?:string|null}={}) {
  const [attempt, setAttempt] = useState(0);
  return <Loader initial={initial} key={attempt} onRetry={() => setAttempt((n) => n + 1)} />;
}

const loadAll = (api: OrbitApi) => loadAutomations(api);
const loadRunner = (api: OrbitApi) => api.workflows.runner();
const loadBoardTasks = (api: OrbitApi) => api.tasks.list();

function Loader({ onRetry,initial }: {initial:string|null; readonly onRetry: () => void }) {
  const query = useOrbitQuery(["workflows", "routines", "agents"], loadAll);
  if (query.status === "loading") {
    return <LoadState>Loading workflows…</LoadState>;
  }
  if (query.status === "error") {
    return (
      <div className="flex-1 p-6">
        <EmptyState
          title="Workflows did not load"
          description={query.error.message}
          action={
            <Button size="orbit" variant="default" onClick={onRetry}>
              Try again
            </Button>
          }
        />
      </div>
    );
  }
  return <Shell initial={initial} data={query.data} />;
}

// Live workflows run on the sidecar. The preview fixture animates a simulated run.
function Shell({ data,initial }: {initial:string|null; readonly data: AutomationsData }) {
  const runner = useOrbitQuery(["workflows"], loadRunner);
  const simulated = runner.status === "ready" && runner.data.available && !runner.data.sidecar;
  return (
    <div className="@container/automation flex min-h-0 min-w-0 flex-1 flex-col">
      <AutomationsBody initial={initial} data={data} simulated={simulated} runnerAvailable={runner.data?.available ?? null} />
    </div>
  );
}

const toRunRows = (item: AutomationItem, rows: ReadonlyArray<RunRow>): ReadonlyArray<RunRow> =>
  item.kind === "workflow"
    ? rows
    : item.workflow.lastRunAt && item.lastResult
      ? [{ id: "last", startedAt: item.workflow.lastRunAt, result: item.lastResult, durationMs: null }]
      : [];

function AutomationsBody({ data, simulated, runnerAvailable,initial }: {initial:string|null; readonly data: AutomationsData; readonly simulated: boolean; readonly runnerAvailable: boolean | null }) {
  const api = useOrbitApi();
  const navigate=useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const machine = useEnvironment(environmentId);
  const { items, agents } = data;
  const [filter, setFilter] = useState<FilterId>("all");
  const [selectedId, setSelectedId] = useState<string | null>(initial);
  const [drawer, setDrawer] = useState<Drawer>(NO_DRAWER);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [queued, setQueued] = useState<{ workflowId: string; taskId?: string } | null>(null);
  const [launchFailure, setLaunchFailure] = useState<{ workflowId: string; message: string } | null>(null);
  const [launching, setLaunching] = useState<string | null>(null);
  const board = useOrbitQuery(["tasks"], loadBoardTasks);
  const { byTask } = useTaskRunViews();

  const visibleItems = items.filter((item) => matchesFilter(item, filter));
  const selected = visibleItems.find((item) => item.id === selectedId) ?? (selectedId ? null : visibleItems[0] ?? null);
  const { run, start, clear } = useRun(api, selected?.id ?? null);
  const workflowId = selected?.kind === "workflow" ? selected.id : null;
  const history = useWorkflowHistory(workflowId);
  const execution = history.status === "ready" && !simulated
    ? history.data.find(row=>row.workflowId===workflowId && row.result==="active" && row.revision!==undefined) : undefined;
  const [confirmation] = useState(()=>new VoiceConfirmation());
  const [cancelReview,reviewCancel] = useState<{key:string;step:number}|null>(null);
  const [changing,setChanging] = useState(false);
  const label = execution?.paused ? "Resume workflow run" : "Pause workflow run";
  const revision = JSON.stringify([workflowId,execution?.id,execution?.revision,label]);
  useVoiceTarget(revision);
  const pendingSteps = execution?.pendingSteps ?? [];
  const targets = pendingSteps.length ? [0,...pendingSteps] : [];
  const cancelled = execution?.cancelledSteps ?? [];
  const cancelLabel = (step:number) => step ? "Cancel branch "+step : "Cancel remaining steps";
  const progress = (execution?.stepProgress??[]).map((step,index)=>{
    const task=board.data?.find(task=>task.id===step.taskId);
    const state=cancelled.includes(index+1)?"Cancelled":step.taskId?task?.state??"Claimed":"Unclaimed";
    return {taskId:step.taskId, description:[(index+1)+". "+agentNameOf(agents,step.agentId),state,step.dependencies.length?"After "+step.dependencies.join(", "):"Independent"].join(" · ")};
  });
  function impact(step:number){
    const affected=step===0?pendingSteps:execution?.stepProgress?.[step-1]?.cancels;
    if(!affected)return "Unclaimed dependent steps will also be skipped.";
    const remaining=pendingSteps.filter(i=>!affected.includes(i));
    return "Skip steps "+affected.join(", ")+". "+(remaining.length?"Keep pending steps "+remaining.join(", ")+".":"No pending steps will remain.");
  }
  function stageCancel(step:number) {
    confirmation.request(revision+":"+step);
    reviewCancel({key:revision,step});
    return cancelLabel(step)+" in "+selected?.workflow.name + ". "+impact(step)+" Claimed steps can finish. Say confirm step cancellation.";
  }
  async function commitCancel() {
    reviewCancel(null);
    if(!cancelReview || !confirmation.consume(revision+":"+cancelReview.step) || cancelReview.key!==revision ||
      changing || !workflowId || !execution || execution.revision===undefined || !api.workflows.cancelSteps) return "Review the current run again.";
    setChanging(true);
    try {
      await api.workflows.cancelSteps(workflowId,execution.id,execution.revision,cancelReview.step);
      history.reload();
      setChanging(false);
      return "Cancelled pending work. Claimed steps can finish.";
    } catch {
      history.reload();
      setChanging(false);
      return "The run may have changed. Review its current steps.";
    }
  }
  async function controlRun() {
    confirmation.cancel();
    if (changing || !workflowId || !execution || execution.revision===undefined || !api.workflows.controlExecution) return "No available run.";
    setChanging(true);
    try {
      const receipt = await api.workflows.controlExecution(workflowId,execution.id,execution.revision,!execution.paused);
      history.reload();
      setChanging(false);
      return receipt.paused ? "Scheduling paused. Claimed steps can finish." : "Scheduling resumed.";
    } catch {
      history.reload();
      setChanging(false);
      return "Could not verify the change. Check run history.";
    }
  }
  useVoiceActions(execution ? [
    {phrases:["read workflow progress"],run:()=>[
      selected?.workflow.name,execution.paused ? "Scheduling paused" : "Scheduling active",
      "Unclaimed steps "+(pendingSteps.join(", ")||"none"),"Cancelled steps "+(cancelled.join(", ")||"none")
    ].join(". ")},
    {phrases:["read workflow steps","read workflow dependencies"],run:()=>progress.map(row=>row.description).join(". ")||"Step details unavailable."},
    ...progress.flatMap((row,i)=>row.taskId?[{phrases:["open workflow step "+(i+1)],run:async()=>{await navigate({to:"/orbit/work",search:{tab:"board"},hash:row.taskId!});return row.description;}}]:[]),
    ...targets.map(step=>({phrases:[cancelLabel(step)],run:()=>stageCancel(step)})),
    {phrases:["confirm step cancellation"],run:commitCancel},
    {phrases:["keep workflow steps"],run:()=>{confirmation.cancel();reviewCancel(null);return "Kept remaining steps."}},
    {phrases:[label],run:()=>{confirmation.request(revision);return label+" for "+selected?.workflow.name+". Claimed steps may finish. Say confirm workflow change.";}},
    {phrases:["confirm workflow change"],run:()=>confirmation.consume(revision)?controlRun():"Review the current run again."},
    {phrases:["cancel workflow change"],run:()=>{confirmation.cancel();return "Canceled."}}
  ]:[]);
  const agentName = useCallback((agentId: string) => agentNameOf(agents, agentId), [agents]);
  const looks = useMemo(() => agentLooks(agents), [agents]);

  const choose = (id: string | null, next: Drawer = NO_DRAWER) => {
    setSelectedId(id);
    setDrawer(next);
    setConfirming(false);
    setProblem(null);
  };
  useVoiceActions(visibleItems.map(item => ({
    phrases: ["show workflow " + item.name, "open automation " + item.name],
    run: () => { choose(item.id); return item.name; },
  })));
  const act = async (task: () => Promise<void>) => {
    setProblem(null);
    try {
      await task();
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : "That did not work.");
    }
  };
  const patchWorkflow = (workflow: Workflow, patch: Partial<Omit<Workflow, "id">>) => api.workflows.update(workflow.id, patch);

  const create = () =>
    act(async () => {
      setBusy(true);
      // No `finally`: the React Compiler does not support it. `act` already catches a failure, so a rethrow ends the same way.
      const made = await api.workflows.create({ name: "New workflow", trigger: { kind: "manual" } }).catch((cause: unknown) => {
        setBusy(false);
        throw cause;
      });
      setBusy(false);
      setFilter("all");
      choose(made.id, { kind: "edit" });
    });
  const toggle = (item: AutomationItem) =>
    act(async () => {
      if (item.kind === "routine") await api.routines.pause(item.id, item.enabled);
      else await api.workflows.setEnabled(item.id, !item.enabled);
    });
  const duplicate = (item: AutomationItem) =>
    act(async () => {
      const copy = await api.workflows.duplicate(item.id);
      choose(copy.id);
    });
  const remove = (item: AutomationItem) =>
    act(async () => {
      if (item.kind === "routine") await api.routines.remove(item.id);
      else await api.workflows.remove(item.id);
      choose(null);
    });
  const move = (workflow: Workflow, id: string, position: Point) =>
    patchWorkflow(workflow, { layout: { ...workflow.layout, [id]: position } }).then(() => undefined);
  const appendStep = (workflow: Workflow) =>
    act(async () => {
      const last = workflow.steps[workflow.steps.length - 1];
      const steps = addStep(workflow.steps, last?.agentId ?? agents[0]?.id ?? "");
      await patchWorkflow(workflow, { steps, layout: layoutFor(steps, workflow.layout) });
      setDrawer({ kind: "edit" });
    });
  const save = async (workflow: Workflow, draft: Draft) => {
    await patchWorkflow(workflow, draftToPatch(draft, workflow));
    setDrawer(NO_DRAWER);
  };

  const studio=macDesktop && environmentId && !simulated ? <WorkflowStudio key={environmentId} environment={environmentId} agents={agents}
    workflow={selected?.kind==="workflow"?selected.workflow:null} history={history.status==="ready"?history.data:[]}
    select={id=>{setFilter("all");choose(id)}}/>:null;
  const list = (
    <RailPane>
    <ListPane
      items={items}
      filter={filter}
      selectedId={selected?.id ?? null}
      busy={busy}
      onFilter={(next) => {
        setFilter(next);
        choose(null);
      }}
      onSelect={(id) => choose(id)}
      onNew={() => void create()}
    />
    </RailPane>
  );
  if (!selected) {
    return (
      <div className="flex min-h-0 flex-1 @max-[42rem]/automation:flex-col">
        {items.length > 0 && list}
        <div className="flex min-w-0 flex-1 flex-col">
        {studio}
        <div className="mx-auto flex w-full max-w-2xl flex-1 items-center justify-center p-6">
          <EmptyState
            motif="workflow"
            title={selectedId ? "Automation unavailable" : items.length > 0 ? "No workflows match" : "No workflows yet"}
            description={items.length > 0 ? "Choose another trigger filter." : "Choose a trigger, then assign the first step to an agent."}
            action={
              <Button size="orbit" variant="default" onClick={() => void create()}>
                New workflow
              </Button>
            }
          />
        </div></div>
      </div>
    );
  }

  const { workflow } = selected;
  const boardRows: RunRow[] = simulated || selected.kind !== "workflow" || board.status !== "ready"
    ? []
    : [...groupRuns(board.data).values()].filter((group) => group.workflowId === workflow.id).flatMap((group) => {
      const tasks = [...group.steps.values()];
      const first = tasks.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
      if (!first) return [];
      const states = stepStates(group, byTask);
      const actions = nextRunActions(workflow.steps, states);
      const result = actions.open ? "active" : actions.stopped !== null ? "failed" : "ok";
      return [{ id: group.runKey, taskId: first.id, startedAt: first.createdAt, result, durationMs: null }];
    });
  const recorded = history.status === "ready" ? history.data.map(({ taskId, ...entry }) => ({
    ...entry,
    ...(taskId ? { taskId } : {}),
  })) : [];
  const recordedIds = new Set(recorded.map((row) => row.id.replaceAll("-", "")));
  const runRows = [...boardRows.filter((row) => !recordedIds.has(row.id)), ...recorded]
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const nodeId = drawer.kind === "detail" ? drawer.nodeId : null;
  return (
    <div className="flex min-h-0 flex-1 @max-[42rem]/automation:flex-col">
      {list}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {studio}
        <div className="flex min-h-0 flex-1">
          <div className={drawer.kind === "none" ? "min-w-0 flex-1" : "min-w-0 flex-1 @max-[60rem]/automation:hidden"}>
            <Canvas
              key={selected.id}
              workflow={runRows[0] ? { ...workflow, lastRunAt: runRows[0].startedAt } : workflow}
              agentName={agentName}
              looks={looks}
              editable={selected.editable}
              runStates={run?.states ?? (execution ? executionStates(execution, workflow.steps, board.data ?? []) : {})}
              selectedNodeId={nodeId}
              onSelectNode={(id) => setDrawer({ kind: "detail", nodeId: id })}
              onMoveNode={(id, position) => move(workflow, id, position)}
              onAddStep={() => void appendStep(workflow)}
              toolbar={
                <Toolbar
                  item={selected}
                  run={run}
                  canRun
                  confirmingDelete={confirming}
                  launching={launching !== null || recorded.some((row) => row.result === "active")}
                  onRun={() => {
                    if (simulated) {
                      void start(selected.id);
                      return;
                    }
                    setProblem(null);
                    setQueued(null);
                    setLaunchFailure(null);
                    setLaunching(selected.id);
                    const launch = selected.kind === "routine"
                      ? requestRoutineRun(selected.id)
                      : api.workflows.run(selected.id).then(
                          () => ({ ok: true as const, taskId: undefined }),
                          (cause: unknown) => ({ ok: false as const, message: cause instanceof Error ? cause.message : String(cause) }),
                        );
                    void launch.then((result) => {
                      if (result.ok) setQueued({ workflowId: selected.id, ...(result.taskId ? { taskId: result.taskId } : {}) });
                      else setLaunchFailure({ workflowId: selected.id, message: result.message });
                    }).finally(() => setLaunching(null));
                  }}
                  onToggle={() => void toggle(selected)}
                  onEdit={() => setDrawer({ kind: "edit" })}
                  onDuplicate={() => void duplicate(selected)}
                  onAskDelete={() => setConfirming(true)}
                  onConfirmDelete={() => void remove(selected)}
                  onCancelDelete={() => setConfirming(false)}
                  onClearRun={clear}
                />
              }
            />
          </div>
          {drawer.kind === "edit" ? (
            <EditDrawer
              key={selected.id}
              workflow={workflow}
              agents={agents}
              onSave={(draft) => save(workflow, draft)}
              onClose={() => setDrawer(NO_DRAWER)}
            />
          ) : null}
          {drawer.kind === "detail" ? (
            <DetailDrawer
              workflow={workflow}
              nodeId={drawer.nodeId}
              agentName={agentName}
              editable={selected.editable}
              onEdit={() => setDrawer({ kind: "edit" })}
              onClose={() => setDrawer(NO_DRAWER)}
            />
          ) : null}
        </div>
        {queued?.workflowId === selected.id ? (
          <p role="status" className="border-t border-border px-4 py-2 text-sm text-muted-foreground">
            Run queued.{" "}
            {queued.taskId && <Link to="/orbit/work" search={{ tab: "board" }} hash={queued.taskId} className="underline underline-offset-4">
              Review the first step
            </Link>}
          </p>
        ) : null}
        {launchFailure?.workflowId === selected.id && (
          <p role="alert" className="border-t border-border px-4 py-2 text-sm text-destructive">
            {launchFailure.message}
          </p>
        )}
        {problem ? (
          <p role="alert" className="border-t border-[var(--orbit-border)] px-4 py-2 text-[length:var(--orbit-text-body)] text-[var(--orbit-danger)]">
            {problem}
          </p>
        ) : null}
        <footer className="flow-foot">
          <RunStrip timeline={macDesktop&&!simulated?<TimelineButton workflow={workflowId??""}/>:null} rows={toRunRows(selected, runRows)} loading={runRows.length === 0 && (history.status === "loading" || (!simulated && board.status === "loading"))} />
          <span className="min-w-0 break-words">
            Runs on <strong className="font-medium text-foreground">{machine?.label ?? (simulated ? "Preview" : "the primary environment")}</strong>
            {runnerAvailable === false && selected.kind === "workflow" ? " · Workflow runner unavailable" : ""}
            {selected.kind === "routine" && !simulated ? " · Legacy routine runs while Orbit is open" : ""}
          </span>
          {execution && <div className="flex flex-wrap items-center gap-2">
            {progress.length>0 && <details className="max-w-full"><summary className="cursor-pointer">Run steps · {progress.length}</summary>
              <ol className="max-h-40 space-y-1 overflow-y-auto py-2">{progress.map((row,i)=><li key={i}>{row.taskId?<Link className="underline" to="/orbit/work" search={{tab:"board"}} hash={row.taskId}>{row.description}</Link>:row.description}</li>)}</ol>
            </details>}
            {cancelled.length>0 && <span>Cancelled · {cancelled.join(", ")}</span>}
            {targets.length>0 && <select className="rounded border bg-background p-1" aria-label="Review cancellation" disabled={changing}
              value="" onChange={event=>{if(event.target.value!=="") stageCancel(Number(event.target.value))}}>
              <option value="">Cancel work…</option>
              {targets.map(step=><option key={step} value={step}>{cancelLabel(step)}</option>)}
            </select>}
            {cancelReview?.key===revision && <div role="status" className="flex flex-wrap items-center gap-2">
              {cancelLabel(cancelReview.step)}? {impact(cancelReview.step)} Claimed steps can finish.
              <Button size="xs" disabled={changing} onClick={()=>void commitCancel().then(message=>setProblem(message.startsWith("Cancelled")?null:message))}>Confirm cancellation</Button>
              <Button size="xs" variant="outline" onClick={()=>{confirmation.cancel();reviewCancel(null)}}>Keep steps</Button>
            </div>}
            <span>{execution.paused ? "Scheduling paused" : "Claimed steps can finish"}</span>
            <Button size="xs" variant="outline" disabled={changing} onClick={()=>void controlRun().then(message=>setProblem(message.startsWith("Could")?message:null))}>{label}</Button>
          </div>}
          {environmentId && <Link {...(macDesktop
            ? linkOptions({ to: "/orbit/fleet", search: { machine: environmentId }, hash: "history" })
            : linkOptions({ to: "/orbit/work", search: { tab: "runs", machine: environmentId } }))} className="bt-action shrink-0">
            <History aria-hidden size={14}/>Machine run history
          </Link>}
        </footer>
      </div>
    </div>
  );
}
