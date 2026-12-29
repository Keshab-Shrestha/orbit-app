import {Inspect} from "../ui/ReviewPanel";
import { CostRange, expandParts, RecipeMenu, StepTools } from "./WorkflowTools";
import { macDesktop } from "../../lib/macDefaults";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { NewGoalDialog } from "../helpers/NewGoalDialog";
import { WorkflowSharing, MethodInfo } from "./WorkflowSharing";
import { Discovery, discoveryRequest, PendingConsent } from "./WorkflowDiscovery";
import { WorkflowPilot, type PriorTrial } from "./WorkflowPilot";
import { Operations } from "./Operations";
import { useOperations } from "./operationFeed";
import { useState, useEffect } from "react";
import { AuthOrchestrationOperateScope } from "@orbit/contracts";
import {
  pilotKey,
  needsCheckpoint,
  needsWorkflowApproval,
  draftPrompt,
  planText,
  workflowKey,
  requirementsForStep,
} from "@orbit/shared/workflowPlan";
import { effectiveDependencies } from "@orbit/shared/workflowGraph";
import { parseSchedule, nextRun } from "@orbit/shared/workflowSchedule";
import { useEnvironmentScope } from "../../state/session";
import { useProjects } from "../../state/entities";
import { Button } from "../../components/ui/button";
import { useOrbitApi } from "../api";
import type { Agent, Workflow, WorkflowRunRecord, WorkflowStep } from "../api/types";
import { Modal } from "../helpers/Modal";
import { layoutFor, removeStep } from "./editorModel";
import { FlowPrompt } from "../../sky/FlowPrompt";
import { offeredWorkflow, consumeWorkflow, type WorkflowSeed } from "./workflowHandoff";
import {
  estimate,
  graphKey,
  requestKey,
  versions,
  performanceSummary,
  timing,
  parallelPair,
  reviewIssue,
  type Insights,
} from "./workflowReview";

type Props = {
  environment: WorkflowSeed["environment"];
  agents: readonly Agent[];
  workflow: Workflow | null;
  history: readonly WorkflowRunRecord[];
  select: (id: string) => void;
};
const input =
  "mt-1 block w-full rounded-md border border-border bg-background/60 px-2 py-1.5 text-sm text-foreground";
const action = "text-xs font-medium text-[var(--orbit-live)] hover:underline disabled:opacity-50";
type View = { kind: "draft"; seed: WorkflowSeed | null } | { kind: "review"; source: Workflow };

export function WorkflowStudio(props: Props) {
  const [view, setView] = useState<View | null>(() => {
    const seed = offeredWorkflow(props.environment);
    return seed && !seed.batch ? { kind: "draft", seed } : null;
  });
  const [batch, setBatch] = useState<{
    seed: { project: string; text: string } | null;
    initial: string;
  } | null>(() => {
    const seed = offeredWorkflow(props.environment);
    if (seed?.batch) return { seed, initial: "" };
    const id =
      typeof window === "undefined"
        ? ""
        : /^#batch-([a-f0-9-]{36})$/.exec(window.location.hash)?.[1];
    return id ? { seed: null, initial: id } : null;
  });
  const [managed,setManaged]=useState(false);
  const primary=usePrimaryEnvironmentId();
  const allowed = useEnvironmentScope(props.environment, AuthOrchestrationOperateScope);
  const { rows } = useOperations(allowed);
  const active = rows.filter((r) => !r.end || r.attention).length;
  useEffect(() => {
    if (view?.kind === "draft") consumeWorkflow(view.seed);
  }, [view]);
  useEffect(() => {
    if (batch?.seed && "batch" in batch.seed) consumeWorkflow(offeredWorkflow(props.environment));
  }, [batch, props.environment]);
  if (!allowed) return null;
  const current = props.workflow;
  const activeTrial = props.history.find(
    (run) =>
      run.workflowId === current?.id &&
      run.result === "active" &&
      run.executedSteps?.some((s,i) => pilotKey(s.id) || (needsCheckpoint(s.prompt)&&!run.cancelledSteps?.includes(i+1))),
  );
  const history = current?.projectId && current.steps.length > 0 && (
    <button
      className="text-xs text-muted-foreground hover:text-foreground"
      onClick={() => setView({ kind: "review", source: current })}
    >
      Versions &amp; performance
    </button>
  );
  const tools = (
    <>
          {current&&primary===props.environment&&<Inspect area="workflows" id={current.id}/>}
      <button className={action} onClick={() => setBatch({ seed: null, initial: "" })}>
        Batch operations{active ? " · " + active : ""}
      </button>
      {macDesktop && primary===props.environment && <button type="button" className={action} onClick={()=>setManaged(true)}>Supervised project</button>}
      {managed && <NewGoalDialog open managed onClose={()=>setManaged(false)}/>}
      <Discovery
        agents={props.agents}
        open={(idea) =>
          setView({
            kind: "draft",
            seed: {
              environment: props.environment,
              project: idea.project,
              name: idea.name,
              text: idea.name,
              idea,
            },
          })
        }
      />
    </>
  );
  return (
    <div className="contents">
      <FlowPrompt
        onDescribe={(text) => setView({ kind: "draft", seed: text ? { environment: props.environment, project: current?.projectId ?? "", text } : null })}
      >
        {tools}{history}
      </FlowPrompt>
      {activeTrial && current?.projectId && (
        <PendingConsent
          key={activeTrial.id}
          project={current.projectId}
          run={activeTrial}
          agents={props.agents}
        />
      )}
      {batch && <Operations {...props} {...batch} close={() => setBatch(null)} />}
      {view && !batch && (
        <StudioPanel
          {...props}
          view={view}
          close={() => setView(null)}
          batch={(project, text) => {
            setView(null);
            setBatch({ initial: "", seed: { project, text } });
          }}
        />
      )}
    </div>
  );
}
function StudioPanel({
  batch,
  view,
  close,
  agents,
  history,
  workflow,
  environment,
  select,
}: Props & { view: View; close: () => void; batch: (project: string, text: string) => void }) {
  const api = useOrbitApi();
  const projects = useProjects().filter((p) => p.environmentId === environment);
  const seed = view.kind === "draft" ? view.seed : null;
  const [prior, setPrior] = useState<PriorTrial>();
  const idea = seed?.idea ?? prior?.idea;
  const [item, setItem] = useState("");
  const source = view.kind === "review" ? view.source : null;
  const [project, setProject] = useState<string>(
    source?.projectId ?? (seed?.project || undefined) ?? (projects.length === 1 ? projects[0]!.id : ""),
  );
  const [text, setText] = useState(seed?.text ?? "");
  const [name, setName] = useState(source?.name ?? seed?.name ?? "");
  const [schedule, setSchedule] = useState("");
  const [assumed, setAssumed] = useState(false);
  const [steps, setSteps] = useState<readonly WorkflowStep[]>(
    source?.steps ?? idea?.steps.map((s, i) => ({ ...s, id: "s" + (i + 1) })) ?? [],
  );
  const [pair, setPair] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ key: string; data: Insights | null } | null>(null);
  const priorId = source?.steps.map((s) => pilotKey(s.id)).find(Boolean);
  useEffect(() => {
    if (!priorId) return;
    const controller = new AbortController();
    void discoveryRequest<PriorTrial>(
      { action: "previous", project, prior: priorId },
      controller.signal,
    )
      .then((r) => {
        if (!controller.signal.aborted) setPrior({ ...r, id: priorId });
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [project, priorId]);
  const bound = projects.some((p) => p.id === project);
  const past =
    source && source.id === workflow?.id && source.projectId === workflow.projectId
      ? history.filter((h) => h.workflowId === source.id)
      : [];
  const tasks = [
    ...new Set(past.flatMap((h) => h.stepTasks?.filter((t): t is string => !!t) ?? [])),
  ].slice(0, 160);
  const key =
    steps.length && bound
      ? JSON.stringify({
          project,
          steps: steps.map((s) =>
            s.prompt
              .replace(/^Orbit (check|output):.*$/gm, "")
              .trim()
              .slice(0, 12000),
          ),
          tasks,
        })
      : "";
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void fetch("/api/rag/workflow-insights", {
        method: "POST",
        cache: "no-store",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: key,
        signal: controller.signal,
      })
        .then(async (response) => (response.ok ? ((await response.json()) as Insights) : null))
        .catch(() => null)
        .then((data) => {
          if (!controller.signal.aborted) setResult({ key, data });
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key]);
  const info = result?.key === key ? result.data : null;
  const assigned = steps.map((s, i) => ({
    ...s,
    agentId:
      s.agentId ||
      (agents.some((a) => a.id === info?.steps[i]?.agent) ? (info?.steps[i]?.agent ?? "") : ""),
  }));
  const planned = idea
    ? assigned.map((s) => ({
        ...s,
        prompt: item.trim() ? s.prompt.replaceAll("{item}", () => item.trim()) : s.prompt,
      }))
    : pair === null
      ? assigned
      : parallelPair(assigned, pair);
  const dependencies = effectiveDependencies(planned);
  const forecast = estimate(planned, info?.steps ?? []);
  const next = schedule.trim() ? nextRun(parseSchedule(schedule)) : null;
  const groups = versions(past);
  const lastGood = groups.findIndex((group) =>
    group.runs.some((r) => r.result === "ok" && !r.cancelledSteps?.length),
  );
  const stale =
    source &&
    (workflow?.id !== source.id ||
      workflow.projectId !== source.projectId ||
      graphKey(workflow.steps) !== graphKey(source.steps));
  const blocker = stale
    ? "The workflow changed. Close this review and reopen the latest version."
    : !bound
      ? "Choose an active project."
      : !name.trim()
        ? "Name this workflow."
        : schedule.trim() && !next
          ? "Review the schedule."
          : source && past.some((r) => r.result === "active")
            ? "Review changes after the run finishes."
            : reviewIssue(planned, agents);
  const changed = !source || graphKey(planned) !== graphKey(source.steps);
  const bestPair = assigned
    .slice(1)
    .flatMap((s, i) => {
      const first = info?.steps[i]?.ms,
        second = info?.steps[i + 1]?.ms;
      if (
        !first ||
        !second ||
        s.agentId === assigned[i]?.agentId ||
        reviewIssue(parallelPair(assigned, i), agents)
      )
        return [];
      return [{ i, saving: Math.min(first, second) }];
    })
    .sort((a, b) => b.saving - a.saving)[0];
  function prepare() {
    const plan = planText(text);
    const parts = seed?.text === text && seed.parts ? seed.parts : expandParts(plan.parts);
    if(!parts){setError("Keep the preview within eight steps. Repeat only review work without external actions or file outputs.");return;}
    if (!parts.length) return;
    setName(seed?.text === text && seed.name ? seed.name : parts[0]!.split("\n")[0]!.slice(0, 100));
    setSchedule(plan.schedule ?? "");
    setAssumed(!!plan.assumed);
    setSteps(parts.map((p, i) => ({ id: "s" + (i + 1), agentId: "", prompt: draftPrompt(p) })));
    setPair(null);
    setError("");
  }
  function edit(index: number, patch: Partial<WorkflowStep>) {
    setSteps(steps.map((s, i) => (i === index ? { ...s, ...patch } : s)));
    setError("");
  }
  async function save(pilot?: string) {
    if (blocker || (!pilot && (saving || !changed))) return;
    if (idea && !pilot) return;
    const ready = pilot
      ? planned.map((s, i) => ({
          agentId: s.agentId,
          prompt: s.prompt.trim(),
          id: "pilot_" + pilot + "_" + i,
        }))
      : planned;
    const layout = layoutFor(ready, source?.layout ?? {});
    if (source) {
      const patch = {
        steps: ready,
        layout,
        enabled: false,
        expectedSteps: source.steps,
        expectedProjectId: project,
      };
      await api.workflows.update(source.id, patch);
      select(source.id);
    } else {
      const list = await api.workflows.list();
      const duplicate = list.find(
        (w) =>
          w.projectId === project &&
          (workflowKey(w.name) === workflowKey(name) ||
            requestKey(w.steps) === requestKey(planned)),
      );
      if (duplicate)
        throw new Error(
          "Already in this project · " + duplicate.name + ". Review the existing workflow.",
        );
      const made = await api.workflows.create({
        name: name.trim(),
        projectId: project,
        trigger: { kind: "manual" },
        steps: ready,
        layout,
      });
      if (pilot && idea)
        await discoveryRequest({ action: "dismiss", project, idea: idea.id }).catch(
          () => undefined,
        );
      if (schedule.trim()) {
        const patch = {
          trigger: { kind: "schedule" as const, every: schedule.trim() },
          enabled: false,
          expectedSteps: made.steps,
          expectedProjectId: project,
        };
        await api.workflows.update(made.id, patch).catch(() => {
          throw new Error(
            "Saved for manual use. Open " +
              made.name +
              " to review the schedule, which could not be saved.",
          );
        });
      }
      select(made.id);
    }
    close();
  }
  return (
    <Modal
      variant="drawer"
      title={
        source
          ? "Versions & performance"
          : idea
            ? "Review workflow suggestion"
            : "Describe a workflow"
      }
      onClose={() => {
        if (!saving) close();
      }}
    >
      <fieldset disabled={saving} className="min-w-0 space-y-4 p-4 text-sm">
        {idea?.transfer && <MethodInfo idea={idea}/>}
        {source && prior && priorId && !prior.idea.transfer && !stale && <WorkflowSharing key={source.id+priorId} project={project} workflow={source.id} prior={priorId}/>}
        {source ? (
          <div className="space-y-2">
            <p className="font-medium">
              {source.name} · {projects.find((p) => p.id === project)?.title}
            </p>
            <p className="text-xs text-muted-foreground">
              Up to 20 recent runs, grouped by executed steps. Averages use successful runs. Tokens
              cover metered main agents only.
            </p>
            {past[0]?.error && (
              <p role="status" className="text-xs">
                {past[0].error}
              </p>
            )}
            {prior && (
              <p className="text-xs text-muted-foreground">
                Approved sample · {prior.manual}s manual effort → {prior.effort}s sample effort.
                Recheck the sample before replacing these steps.
              </p>
            )}
            {!groups.length && <p>No completed versions for this project yet.</p>}
            {groups.map(({ steps: version, runs }, i) => {
              const first = runs[0]!;
              const current = graphKey(version) === graphKey(source.steps);
              return (
                <div
                  key={first.id}
                  className="space-y-1 rounded-lg border border-border p-3 text-xs"
                >
                  <p className="font-medium">
                    {current ? "Current steps" : "Earlier steps"} ·{" "}
                    {new Date(first.startedAt).toLocaleString()}
                  </p>
                  <p className="text-muted-foreground">
                    {performanceSummary(runs, info?.usage ?? [])}
                  </p>
                  {!current && (
                    <button
                      className={action}
                      onClick={() => {
                        setSteps(version);
                        setPair(null);
                        setError("");
                      }}
                    >
                      {i > 0 && i === lastGood
                        ? "Review last working steps"
                        : "Preview these steps"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <>
            <label className="block">
              Project
              <select
                className={input}
                disabled={!!seed?.project}
                value={project}
                onChange={(e) => {
                  setProject(e.target.value);
                  setSteps([]);
                }}
              >
                <option value="">Choose project</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </label>
            {!steps.length ? (
              <>
                {!text.trim()&&<RecipeMenu choose={setText}/>}
                <label className="block">
                  What should Orbit do?
                  <textarea
                    rows={5}
                    className={input}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    placeholder="Every Sunday, review project work, check failed assignments and prepare a report."
                  />
                </label>
                <p className="text-xs text-muted-foreground">
                  Use “then” or numbered lines for separate steps. Add “Output: report.md” on its
                  own line to require a changed file. “Repeat 2 times: review the draft” adds two passes. Review up to eight steps before saving.
                </p>
                <Button size="orbit" disabled={!bound || !text.trim()} onClick={prepare}>
                  Preview steps
                </Button>
                <button
                  className={"ml-3 " + action}
                  disabled={!bound || !text.trim()}
                  onClick={() => batch(project, text)}
                >
                  Use for a batch
                </button>
              </>
            ) : (
              <>
                <button className={action} onClick={() => setSteps([])}>
                  Edit request
                </button>
                <label className="block">
                  Name
                  <input
                    className={input}
                    maxLength={200}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                {idea ? (
                  <div className="space-y-2 text-xs">
                    <p>
                      Drafted from {idea.count} verified{" "}
                      {idea.kind === "batch" ? "batches" : "runs"}. Review each step and its Orbit
                      check. Only the input you enter will replace {"{item}"} in saved instructions.
                    </p>
                    <label className="block">
                      Input for {"{item}"}
                      <input
                        className={input}
                        maxLength={400}
                        value={item}
                        onChange={(e) => setItem(e.target.value)}
                        placeholder="Item or relative file path"
                      />
                    </label>
                  </div>
                ) : (
                  <label className="block">
                    Proposed schedule
                    <input
                      className={input}
                      placeholder="Manual only"
                      value={schedule}
                      onChange={(e) => {
                        setSchedule(e.target.value);
                        setAssumed(false);
                      }}
                    />
                  </label>
                )}
                {next && (
                  <p className="text-xs text-muted-foreground">
                    {assumed ? "Suggested time · " : ""}Next if enabled · {next.toLocaleString()}
                  </p>
                )}
              </>
            )}
          </>
        )}
        {steps.length > 0 && (
          <>
            <div className="text-xs text-muted-foreground" role="status">
              {result?.key !== key && bound
                ? "Checking project history…"
                : forecast
                  ? "Estimated from similar work · " + forecast
                  : "No estimate available. Estimates need three comparable measured successes."}
            </div>
            {!idea && !priorId && <CostRange stats={info?.steps??[]} count={planned.length}/>}
            {source && changed && (
              <div className="space-y-1 rounded-md border border-border p-2 text-xs">
                <p>
                  Preview · {planned.length} steps. Applying replaces the current steps. Only
                  executed versions appear in history.
                </p>
                <button
                  className={action}
                  onClick={() => {
                    setSteps(source.steps);
                    setPair(null);
                    setError("");
                  }}
                >
                  Reset preview
                </button>
              </div>
            )}
            {planned.map((s, i) => {
              const stat = info?.steps[i];
              const owner = agents.find((a) => a.id === s.agentId);
              const waits = dependencies.get(s.id) ?? [];
              const similar = planned.findIndex((row) => requestKey([row]) === requestKey([s]));
              const rule = requirementsForStep(s.prompt);
              return (
                <div key={s.id} className="space-y-2 rounded-lg border border-border p-3">
                  <p className="text-xs font-medium">
                    Step {i + 1} ·{" "}
                    {waits.length
                      ? "After " +
                        waits.map((id) => planned.findIndex((v) => v.id === id) + 1).join(", ")
                      : "At start"}
                  </p>
                  {!idea&&!priorId&&<StepTools steps={planned} index={i} update={next=>{setPair(null);setSteps(next);setError("")}}/>}
                  <textarea
                    aria-label={"Instructions for step " + (i + 1)}
                    className={input}
                    rows={4}
                    value={steps[i]!.prompt}
                    onChange={(e) => edit(i, { prompt: e.target.value })}
                  />
                  <select
                    className={input}
                    aria-label={"Agent for step " + (i + 1)}
                    value={s.agentId}
                    onChange={(e) => edit(i, { agentId: e.target.value })}
                  >
                    <option value="">Choose agent</option>
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} · {a.role}
                      </option>
                    ))}
                  </select>
                  <div className="space-y-1 text-xs text-muted-foreground">
                    {owner && (
                      <p>
                        {owner.model ?? "Default routing"} · {owner.folderGrants.length} folder
                        grants{owner.browser ? " · Browser access" : ""}
                        {idea && owner.folderGrants.length > 0 && (
                          <span className="block break-all">{owner.folderGrants.join(" · ")}</span>
                        )}
                        {idea && owner.skillIds.length > 0 && (
                          <span className="block break-all">
                            Assigned skills · {owner.skillIds.join(", ")}
                          </span>
                        )}
                      </p>
                    )}
                    {stat?.agent === s.agentId && stat?.reason && <p>{stat.reason}</p>}
                    {stat?.ms != null && (
                      <p>
                        {timing(stat.ms)} average · {stat.samples} timed samples
                      </p>
                    )}
                    {stat?.faster && <p>{stat.faster}</p>}
                    {stat?.repeated.includes(s.agentId) && (
                      <p>At least two recent failures on similar work. Review the assignment.</p>
                    )}
                    {stat?.agent &&
                      stat.agent !== s.agentId &&
                      agents.some((a) => a.id === stat.agent) && (
                        <button
                          className={action}
                          onClick={() => edit(i, { agentId: stat.agent! })}
                        >
                          Try {agents.find((a) => a.id === stat.agent)?.name} · {stat.reason}
                        </button>
                      )}
                    {similar < i && (
                      <p>Similar to step {similar + 1}. Check whether both are needed.</p>
                    )}
                    {idea && (needsWorkflowApproval(s.prompt) || owner?.browser) && (
                      <p>Requires separate approval before this step runs.</p>
                    )}
                    {rule.files.length > 0 && (
                      <p>Requires a recorded change · {rule.files.join(", ")}</p>
                    )}
                    {!rule.checks.length && <p>No final verification requested.</p>}
                    {steps.length > 1 && (steps.every((st) => st.dependsOn === undefined) || (!idea&&!priorId)) && (
                      <button
                        className={action}
                        onClick={() => {
                          setSteps(steps.every((st)=>st.dependsOn===undefined)?removeStep(steps,s.id):steps.filter(st=>st.id!==s.id).map(st=>({...st,dependsOn:[...new Set((dependencies.get(st.id)??[]).flatMap(dep=>dep===s.id?waits:[dep]))]})));
                          setPair(null);
                        }}
                      >
                        Remove step {i + 1}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {!idea && steps.length > 1 && steps.every((s) => s.dependsOn === undefined) && (
              <label className="block text-xs">
                {bestPair && (
                  <span className="mb-2 block text-muted-foreground">
                    If steps {bestPair.i + 1} and {bestPair.i + 2} are independent, running them
                    together could save about {timing(bestPair.saving)} based on similar work.
                  </span>
                )}
                Run independent read-only steps together
                <select
                  className={input}
                  value={pair ?? ""}
                  onChange={(e) => setPair(e.target.value === "" ? null : Number(e.target.value))}
                >
                  <option value="">Keep sequential</option>
                  {assigned.slice(1).map((s, i) => (
                    <option
                      value={i}
                      key={s.id}
                      disabled={!!reviewIssue(parallelPair(assigned, i), agents)}
                    >
                      Steps {i + 1} and {i + 2} together, then wait for both
                    </option>
                  ))}
                </select>
              </label>
            )}
            {priorId && !prior ? (
              <p role="status">{error || "Loading previous approval…"}</p>
            ) : idea ? (
              <>
                {steps.length < 8 && (
                  <button
                    className={action}
                    onClick={() =>
                      setSteps([
                        ...steps,
                        {
                          id: "s" + (Math.max(0, ...steps.map((s) => Number(s.id.slice(1)))) + 1),
                          agentId: "",
                          prompt: draftPrompt("Review the previous result independently."),
                        },
                      ])
                    }
                  >
                    Add step
                  </button>
                )}
                <WorkflowPilot
                  prior={prior}
                  idea={idea}
                  steps={planned}
                  blocker={blocker}
                  save={save}
                  busy={saving}
                  setBusy={setSaving}
                />
              </>
            ) : (
              <>
                <p className="text-xs text-muted-foreground">
                  Saving leaves automatic starts off. Run manually to try these steps with real
                  project access. Review the result before turning on a trigger.
                  {source ? " The current trigger stays in place." : ""}
                </p>
                {(error || blocker) && (
                  <p role="alert" className="text-xs">
                    {error || blocker}
                  </p>
                )}
                <Button
                  size="orbit"
                  disabled={!!blocker || !changed || saving}
                  onClick={() => {
                    setSaving(true);
                    setError("");
                    void save().catch((cause: unknown) => {
                      setSaving(false);
                      setError(cause instanceof Error ? cause.message : "Could not save workflow.");
                    });
                  }}
                >
                  {source ? "Apply steps and turn off automatic starts" : "Save for trial"}
                </Button>
              </>
            )}
          </>
        )}
      </fieldset>
    </Modal>
  );
}
