import { runUiTask } from "~/lib/runUiTask";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useOrbitApi, type Workflow, type Agent } from "../api";
import { useEnvironmentScope } from "../../state/session";
import {
  needsWorkflowApproval,
  recoveryPrefix,
  recoveryStep,
  requirementsForStep,
  pilotKey,
} from "@orbit/shared/workflowPlan";
import { layoutFor } from "./editorModel";
import { graphKey } from "./workflowReview";
import { macDesktop } from "../../lib/macDefaults";
import { AuthOrchestrationOperateScope, ThreadId, type EnvironmentId } from "@orbit/contracts";
import { GitFork, History, ChevronRight } from "lucide-react";
import { ComposerHandleContext } from "../../composerHandleContext";
import { BackgroundThreadContext } from "../../components/chat/backgroundThread";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useThreadShells } from "../../state/entities";
import { useOrbitQuery, type OrbitApi, type WorkflowRunRecord, type Task } from "../api";
import { Modal } from "../helpers/Modal";
import { useTaskRunViews, type TaskRunInfo } from "../helpers/useTaskRunViews";
import { span } from "./OperationProgress";
import { agentNameOf, loadAutomations } from "./model";

const ChatView = lazy(() => import("../../components/ChatView"));
const loadTasks = (api: OrbitApi) => api.tasks.list();

function runSteps(
  run: WorkflowRunRecord,
  tasks: Map<string, Task>,
  views: ReadonlyMap<string, TaskRunInfo>,
  questions: Set<string>,
  approvals: Set<string>,
) {
  const snapshot = run.executedSteps ?? [];
  const progress =
    run.stepProgress ??
    snapshot.map((s, i) => ({
      agentId: s.agentId,
      taskId: run.stepTasks?.[i] ?? null,
      dependencies:
        s.dependsOn
          ?.map((id) => snapshot.findIndex((item) => item.id === id) + 1)
          .filter((n) => n > 0) ?? (i ? [i] : []),
    }));
  return progress.map((step, i) => {
    const task = step.taskId ? tasks.get(step.taskId) : undefined;
    const info = step.taskId ? views.get(step.taskId) : undefined;
    const active = run.result === "active";
    const thread = info?.run.threadId;
    const pending = active && info?.view.label === "Needs you";
    const question = pending && !!thread && questions.has(thread);
    const approval = pending && !!thread && approvals.has(thread);
    const cancelled = run.cancelledSteps?.includes(i + 1);
    const stored = task?.state === "needs-you" ? "Review" : (task?.state ?? "Claimed");
    function stepStatus() {
      if (cancelled) return "Cancelled";
      if (!step.taskId) return active ? "Pending" : "Skipped";
      if (question) return "Question";
      if (approval) return "Approval";
      if (pending) return "Input requested";
      if (!active && run.result === "ok") return "Done";
      if (
        info &&
        info.view.label !== "Earlier run" &&
        info.view.label !== "Thread not loaded" &&
        (active || !info.view.active)
      )
        return info.view.label;
      if (!active && (stored === "running" || stored === "queued")) return "Stopped";
      return stored.charAt(0).toUpperCase() + stored.slice(1);
    }
    const state = stepStatus();
    const affects = progress.flatMap((other, k) =>
      other.dependencies.includes(i + 1) ? [k + 1] : [],
    );
    return {
      ...step,
      task,
      thread,
      state,
      question,
      approval,
      pending,
      affects,
      index: i + 1,
      prompt: snapshot[i]?.prompt,
      output: info?.text,
    };
  });
}
type Step = ReturnType<typeof runSteps>[number];

function Replay({ run, steps }: { run: WorkflowRunRecord; steps: Step[] }) {
  const [open, setOpen] = useState(false);
  if (!steps.some((s) => s.task)) return null;
  return (
    <details
      className="mt-3 rounded-lg border p-3 text-xs"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer">Replay recorded activity</summary>
      {open && <HistoryEvents key={run.id} run={run} steps={steps} />}
    </details>
  );
}

function HistoryEvents({ run, steps }: { run: WorkflowRunRecord; steps: Step[] }) {
  const [position, seek] = useState(0);
  const ids = JSON.stringify(steps.flatMap((s) => (s.task ? [s.task.id] : [])));
  const history = useOrbitQuery(
    ["tasks"],
    useCallback(
      async (api: OrbitApi) => {
        const list = JSON.parse(ids) as string[];
        const details = new Map<string, Awaited<ReturnType<OrbitApi["helpers"]["taskDetail"]>>>();
        for (let i = 0; i < list.length; i += 4) {
          await Promise.all(
            list.slice(i, i + 4).map(async (id) => {
              const detail = await api.helpers.taskDetail(id).catch(() => null);
              if (detail?.taskId === id) details.set(id, detail);
            }),
          );
        }
        return details;
      },
      [ids],
    ),
  );
  const start = Date.parse(run.startedAt);
  const end = run.durationMs == null ? Infinity : start + run.durationMs;
  const events = steps
    .flatMap((step) => {
      if (!step.task) return [];
      const detail = history.data?.get(step.task.id);
      const assigned = Date.parse(step.task.createdAt);
      const last = Date.parse(step.task.updatedAt);
      return [
        { time: assigned, step, title: "Assigned" },
        ...(detail?.events ?? [])
          .filter((e) => e.kind === "state")
          .map((e) => ({ time: Date.parse(e.at), step, title: e.text })),
        ...(detail?.checkpoints ?? []).map((c) => ({
          time: Date.parse(c.at),
          step,
          title: "File checkpoint · " + c.path + (c.undone ? " · since restored" : ""),
        })),
        ...(!detail && last > assigned ? [{ time: last, step, title: "Last task update" }] : []),
      ];
    })
    .filter((e) => e.time >= start && e.time <= end)
    .sort((a, b) => a.time - b.time);
  if (history.status === "loading") return <p>Loading recorded events…</p>;
  const current = Math.min(position, events.length - 1);
  const event = events[current];
  if (!event) return <p>No events recorded during this run.</p>;
  return (
    <div>
      <p className="mt-2">
        Step {event.step.index} · {span(event.time - start)} after start
      </p>
      <div className="bt-toolbar mt-3">
        <button
          className="bt-action"
          type="button"
          disabled={!current}
          onClick={() => seek(current - 1)}
        >
          Previous
        </button>
        <input
          className="min-w-12 flex-1 accent-[var(--bt-accent)]"
          type="range"
          aria-label="Recorded event"
          min={0}
          max={events.length - 1}
          value={current}
          onChange={(e) => seek(Number(e.target.value))}
        />
        <button
          className="bt-action"
          type="button"
          disabled={current === events.length - 1}
          onClick={() => seek(current + 1)}
        >
          Next
        </button>
      </div>
      <p aria-live="polite" className="mt-2 break-words">
        {current + 1}/{events.length} · {new Date(event.time).toLocaleTimeString()} · {event.title}{" "}
        · {event.step.task?.title}
      </p>
      <p className="mt-1">
        {event.step.dependencies.length
          ? "Input from step " + event.step.dependencies.join(", ")
          : "Independent step"}
      </p>
      <p className="mt-1 text-muted-foreground">
        {steps.some((s) => s.task && !history.data?.has(s.task.id))
          ? "Partial history · Some tasks only have timestamps. "
          : ""}
        Replay runs no actions.
      </p>
    </div>
  );
}

function Recovery({
  run,
  steps,
  workflow,
  agents,
  environment,
}: {
  run: WorkflowRunRecord;
  steps: Step[];
  workflow: Workflow;
  agents: readonly Agent[];
  environment: EnvironmentId;
}) {
  const api = useOrbitApi();
  const allowed = useEnvironmentScope(environment, AuthOrchestrationOperateScope);
  const [note, write] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, report] = useState("");
  const [made, setMade] = useState("");
  const [selected, choose] = useState("");
  const [resume, continueChain] = useState(false);
  const snapshot = run.executedSteps;
  if (
    !allowed ||
    !snapshot?.length ||
    !workflow.projectId ||
    snapshot.some((s) => pilotKey(s.id) || recoveryStep(s.prompt))
  )
    return null;
  const failed = steps.filter((s) => s.task?.state === "failed" && s.state !== "Cancelled");
  const eligible = (s: Step) => {
    const agent = agents.find((a) => a.id === s.agentId);
    const rule = requirementsForStep(s.prompt ?? "");
    return (
      agent &&
      !agent.browser &&
      !agent.folderGrants.length &&
      !!s.prompt &&
      !rule.files.length &&
      !rule.invalid &&
      !needsWorkflowApproval(s.prompt)
    );
  };
  const options = failed.filter(eligible);
  const step = options.find((s) => String(s.index) === selected) ?? options[0];
  if (!step || !step.prompt || !step.task)
    return (
      <p className="text-xs">
        No eligible read-only retry. Inspect the failed task and any external effects before
        continuing.
      </p>
    );
  const name =
    "Recovery " + run.id.slice(0, 8) + " · step " + step.index + " · " + workflow.name.slice(0, 55);
  const prompt = [
    recoveryPrefix +
      " Review the failed step before proceeding. Analysis only. Do not change files or external services.",
    step.prompt,
    ...(note.trim() ? ["Owner-reviewed context from earlier steps", note.trim()] : []),
  ].join("\n");
  const prerequisites = step.dependencies.map((n) => steps[n - 1]);
  const blocked = prerequisites.some(
    (p) => !p?.task || p.task.state !== "done" || p.state === "Cancelled",
  );
  const chain: Step[] = [];
  let cursor = step;
  while (cursor.affects.length === 1) {
    const next = steps[cursor.affects[0]! - 1];
    if (
      !next ||
      next.index <= cursor.index ||
      next.dependencies.length !== 1 ||
      next.taskId ||
      next.state !== "Skipped" ||
      !eligible(next)
    )
      break;
    chain.push(next);
    cursor = next;
  }
  const draft = [
    { id: "s1", prompt, agentId: step.agentId },
    ...(resume ? chain : []).map((next, i) => ({
      id: "s" + (i + 2),
      agentId: next.agentId,
      prompt:
        recoveryPrefix +
        " Analysis only. Do not change files or external services.\n" +
        next.prompt,
    })),
  ];
  const invalid =
    blocked ||
    draft.some(
      (s) =>
        s.prompt.length > 20000 ||
        needsWorkflowApproval(s.prompt) ||
        requirementsForStep(s.prompt).invalid,
    ) ||
    needsWorkflowApproval(prompt) ||
    requirementsForStep(prompt).files.length > 0 ||
    prompt.length > 20000;
  async function save() {
    if (busy || made || invalid) return;
    setBusy(true);
    report("");
    await runUiTask(
      async () => {
        const fresh = new Map((await api.tasks.list()).map((t) => [t.id, t]));
        if (
          [step, ...prerequisites].some(
            (s) =>
              !s?.task ||
              fresh.get(s.task.id)?.updatedAt !== s.task.updatedAt ||
              fresh.get(s.task.id)?.state !== s.task.state,
          )
        )
          throw new Error("Task status changed. Review the run again.");
        const list = await api.workflows.list();
        const current = list.find((w) => w.id === workflow.id);
        if (
          !current?.projectId ||
          current.projectId !== workflow.projectId ||
          current.execution ||
          graphKey(current.steps) !== graphKey(snapshot!)
        )
          throw new Error("The workflow changed or is running. Review the current version first.");
        if (list.some((w) => w.projectId === current.projectId && w.name === name))
          throw new Error("This recovery draft already exists. Open it in Automations.");
        await api.workflows.create({
          name,
          projectId: current.projectId,
          trigger: { kind: "manual" },
          steps: draft,
          layout: layoutFor(draft, {}),
        });
        setMade(name);
      },
      (e) => {
        report(e instanceof Error ? e.message : "Could not create the recovery workflow.");
      },
      () => {
        setBusy(false);
      },
    );
  }
  return (
    <details className="mt-3 rounded-lg border p-3 text-xs">
      <summary className="cursor-pointer">Review read-only recovery</summary>
      {made ? (
        <p role="status">Saved “{made}”. Open it in Automations for a manual run.</p>
      ) : (
        <fieldset disabled={busy} className="mt-2 space-y-2">
          <p>
            Retry in a new manual workflow. Completed steps stay in the original run. Browser, write
            and external actions are excluded.
          </p>
          <select
            aria-label="Failed step"
            value={step.index}
            onChange={(e) => {
              choose(e.target.value);
              continueChain(false);
              write("");
              report("");
            }}
          >
            {options.map((s) => (
              <option key={s.index} value={s.index}>
                Step {s.index}
              </option>
            ))}
          </select>
          <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words font-sans">
            {step.prompt}
          </pre>
          {!!chain.length && (
            <label className="block">
              <input
                type="checkbox"
                checked={resume}
                onChange={(e) => continueChain(e.target.checked)}
              />{" "}
              Continue through unstarted read-only steps {chain.map((s) => s.index).join(", ")}
            </label>
          )}
          {blocked && <p role="alert">Recovery paused until all required steps are marked done.</p>}
          {step.dependencies.length > 0 && (
            <p>
              Check the results of steps {step.dependencies.join(", ")} below. Include only inputs
              you verified.
            </p>
          )}
          <textarea
            value={note}
            onChange={(e) => write(e.target.value)}
            maxLength={4000}
            className="w-full rounded border p-2"
            aria-label="Verified context"
            placeholder="Verified inputs for this step"
          />
          {invalid && !blocked && (
            <p>Use a shorter read-only brief without external requests or declared outputs.</p>
          )}
          <button
            className="bt-action"
            type="button"
            disabled={invalid || (!!step.dependencies.length && !note.trim())}
            onClick={() => void save()}
          >
            Save manual recovery
          </button>
          {message && <p role="alert">{message}</p>}
        </fieldset>
      )}
    </details>
  );
}

function StepView({
  step,
  environment,
  name,
  reply,
}: {
  step: Step;
  environment: EnvironmentId;
  name: string;
  reply: (step: Step) => void;
}) {
  const { task, state, thread } = step;
  return (
    <li data-state={state} data-request={step.pending} className="bt-step">
      <div className="bt-toolbar">
        <strong className="break-words">
          {step.index}. {name}
        </strong>
        <span>{state}</span>
      </div>
      {task && <div className="break-words">{task.title}</div>}
      <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
        <span>
          {step.dependencies.length ? "After " + step.dependencies.join(", ") : "Independent"}
        </span>
        {step.affects.length > 0 && <span>Leads to {step.affects.join(", ")}</span>}
        {task && (
          <time dateTime={task.createdAt}>
            Assigned {new Date(task.createdAt).toLocaleTimeString()}
          </time>
        )}
      </div>
      {(step.prompt || task?.detail || step.output) && (
        <details className="py-1 text-xs">
          <summary className="cursor-pointer">
            Instructions{step.output ? " and latest response" : ""}
          </summary>
          <div className="max-h-60 overflow-auto whitespace-pre-wrap break-words py-2">
            {step.prompt || task?.detail}
            {step.output && <p className="mt-2 border-t pt-2">{step.output}</p>}
          </div>
        </details>
      )}
      <div className="flex gap-3 items-center text-xs">
        {step.pending && thread && (
          <button type="button" className="bt-action" onClick={() => reply(step)}>
            {step.question ? "Answer here" : "Review here"}
            <ChevronRight size={12} />
          </button>
        )}
        {thread && (
          <Link
            className="underline"
            to="/$environmentId/$threadId"
            params={{ environmentId: environment, threadId: ThreadId.make(thread) }}
          >
            Open chat
          </Link>
        )}
        {task && (
          <Link className="underline" to="/orbit/work" search={{ tab: "board" }} hash={task.id}>
            Review task
          </Link>
        )}
      </div>
    </li>
  );
}

export function Reply({
  backLabel = "Back to timeline",
  environment,
  thread,
  title,
  back,
}: {
  environment: EnvironmentId;
  thread: string;
  title: string;
  backLabel?: string;
  back: () => void;
}) {
  const navigate = useNavigate();
  const threadId = ThreadId.make(thread);
  const panel = useMemo(() => {
    const open = () => {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: environment, threadId },
      });
    };
    return { openToolDiff: open, runShellCommand: open };
  }, [environment, threadId, navigate]);
  return (
    <div className="flex flex-col flex-1 min-h-0 gap-3">
      <div className="flex items-center gap-2">
        <button type="button" className="bt-action shrink-0" onClick={back}>
          {backLabel}
        </button>
        <strong className="truncate text-sm">{title}</strong>
      </div>
      <div data-side-chat-pane className="min-h-0 flex-1 overflow-hidden flex flex-col">
        <BackgroundThreadContext value>
          <ComposerHandleContext value={null}>
            <Suspense fallback={<p>Loading chat…</p>}>
              <ChatView
                environmentId={environment}
                threadId={threadId}
                embedded={panel}
                routeKind="server"
              />
            </Suspense>
          </ComposerHandleContext>
        </BackgroundThreadContext>
      </div>
    </div>
  );
}

function Timeline({
  environment,
  initial,
  inbox,
}: {
  environment: EnvironmentId;
  initial: string;
  inbox: boolean;
}) {
  const flows = useOrbitQuery(["workflows", "routines", "agents"], loadAutomations);
  const tasks = useOrbitQuery(["tasks"], loadTasks);
  const views = useTaskRunViews();
  const shells = useThreadShells();
  const [filter, setFilter] = useState(inbox ? "Requests" : "All");
  const [workflow, select] = useState(initial);
  const [order, sort] = useState("Newest");
  const [now, tick] = useState(Date.now);
  const [limit, more] = useState(15);
  const [reply, respond] = useState<{ thread: string; title: string } | null>(null);
  const items = flows.data?.items.filter((x) => x.kind === "workflow") ?? [];
  const taskMap = new Map(tasks.data?.map((t) => [t.id, t]));
  const local = shells.filter((s) => s.environmentId === environment);
  const questions = new Set<string>(local.filter((s) => s.hasPendingUserInput).map((s) => s.id));
  const approvals = new Set<string>(local.filter((s) => s.hasPendingApprovals).map((s) => s.id));
  const rows = items.flatMap((item) =>
    (item.history ?? []).map((run) => {
      const steps = runSteps(run, taskMap, views.byTask, questions, approvals);
      const waiting = steps.filter((s) => s.pending).length;
      const elapsed =
        run.result === "active" ? Math.max(0, now - Date.parse(run.startedAt)) : run.durationMs;
      return { item, run, steps, waiting, elapsed };
    }),
  );
  const live = rows.some((row) => row.run.result === "active");
  useEffect(() => {
    if (!live || reply) return;
    const timer = window.setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live, reply]);
  if (reply)
    return (
      <Reply
        environment={environment}
        thread={reply.thread}
        title={reply.title}
        back={() => respond(null)}
      />
    );
  if (flows.status === "error" || tasks.status === "error")
    return (
      <div role="alert">
        Could not load workflow timelines.{" "}
        <button
          className="bt-action"
          type="button"
          onClick={() => {
            flows.reload();
            tasks.reload();
          }}
        >
          Retry
        </button>
      </div>
    );
  if (!flows.data || !tasks.data) return <p role="status">Loading workflows…</p>;
  const scoped = rows.filter((r) => !workflow || r.item.id === workflow);
  const visible = scoped
    .filter(({ steps, waiting, run }) => {
      switch (filter) {
        case "Requests":
          return waiting > 0;
        case "Questions":
          return steps.some((s) => s.question);
        case "Approvals":
          return steps.some((s) => s.approval);
        case "Running":
          return run.result === "active" && !run.paused;
        case "Paused":
          return run.result === "active" && run.paused;
        case "Failed":
          return run.result === "failed";
        case "Completed":
          return run.result === "ok";
        default:
          return true;
      }
    })
    .sort((a, b) => {
      const recent = Date.parse(b.run.startedAt) - Date.parse(a.run.startedAt);
      switch (order) {
        case "Oldest":
          return -recent;
        case "Longest":
          return (b.elapsed ?? -1) - (a.elapsed ?? -1) || recent;
        case "Workflow":
          return a.item.name.localeCompare(b.item.name) || recent;
        case "Requests first":
          return b.waiting - a.waiting || recent;
        default:
          return recent;
      }
    });
  return (
    <div className="space-y-3 text-sm">
      <div className="bt-toolbar bt-filters">
        <select
          aria-label="Filter by workflow"
          value={workflow}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">All workflows</option>
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by status or request"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          {[
            "All",
            "Requests",
            "Questions",
            "Approvals",
            "Running",
            "Paused",
            "Failed",
            "Completed",
          ].map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
        <select aria-label="Sort runs" value={order} onChange={(e) => sort(e.target.value)}>
          {["Newest", "Oldest", "Longest", "Workflow", "Requests first"].map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      </div>
      <p className="text-xs text-muted-foreground">
        Primary machine · {visible.length} of {scoped.length} recent runs ·{" "}
        {views.ready
          ? scoped.reduce((n, s) => n + s.waiting, 0) + " steps awaiting input"
          : "Checking requests…"}
      </p>
      {visible.length === 0 && (
        <p role="status">
          No matching runs.{" "}
          <button
            type="button"
            className="bt-action"
            onClick={() => {
              select("");
              setFilter("All");
            }}
          >
            Show all
          </button>
        </p>
      )}
      {visible.slice(0, limit).map(({ item, run, steps, waiting, elapsed }) => {
        const done = steps.filter((s) => s.state === "Done").length;
        const running = steps.filter((s) => s.state === "Running").length;
        const label =
          run.result === "active"
            ? run.paused
              ? "Paused"
              : "Active"
            : run.result === "ok"
              ? "Completed"
              : run.result === "failed"
                ? "Failed"
                : run.cancelledSteps?.length
                  ? "Cancelled"
                  : "Skipped";
        return (
          <details className="bt-panel" key={run.id} open={waiting > 0}>
            <summary className="cursor-pointer">
              <strong>{item.name}</strong> · {label}
              {elapsed !== null ? " · " + span(elapsed) : ""}
              <div className="bt-toolbar text-xs text-muted-foreground mt-1">
                <time dateTime={run.startedAt}>{new Date(run.startedAt).toLocaleString()}</time>
                {steps.length > 0 && (
                  <span>
                    {done}/{steps.length} done
                    {running > 1 ? " · " + running + " in parallel" : running ? " · 1 running" : ""}
                    {waiting ? " · " + waiting + " need input" : ""}
                  </span>
                )}
              </div>
              {steps.length > 0 && (
                <div className="bt-segments" aria-label="Steps in workflow order">
                  {steps.map((s) => (
                    <i
                      key={s.index}
                      data-state={s.state}
                      data-request={s.pending}
                      title={s.index + ". " + s.state}
                    />
                  ))}
                </div>
              )}
            </summary>
            {macDesktop && steps.length > 0 && <Replay run={run} steps={steps} />}
            {macDesktop && run.result === "failed" && (
              <Recovery
                environment={environment}
                run={run}
                workflow={item.workflow}
                steps={steps}
                agents={flows.data.agents}
              />
            )}
            {run.error && <p className="py-2 break-words text-destructive">{run.error}</p>}
            {!steps.length && (
              <p className="pt-2 text-muted-foreground">
                No step snapshot recorded.{" "}
                {run.taskId && (
                  <Link
                    className="underline"
                    to="/orbit/work"
                    search={{ tab: "board" }}
                    hash={run.taskId}
                  >
                    Review task
                  </Link>
                )}
              </p>
            )}
            {steps.length > 0 && (
              <ol className="pt-3">
                {steps.map((step) => (
                  <StepView
                    key={step.index}
                    environment={environment}
                    name={agentNameOf(flows.data.agents, step.agentId)}
                    step={step}
                    reply={(s) => {
                      if (s.thread)
                        respond({ thread: s.thread, title: s.task?.title ?? item.name });
                    }}
                  />
                ))}
              </ol>
            )}
          </details>
        );
      })}
      {limit < visible.length && (
        <button className="bt-action" type="button" onClick={() => more(limit + 15)}>
          Show more runs
        </button>
      )}
    </div>
  );
}
export function TimelineButton({
  workflow = "",
  inbox = false,
}: {
  workflow?: string;
  inbox?: boolean;
}) {
  const environment = usePrimaryEnvironmentId();
  const [open, show] = useState(false);
  if (!environment) return null;
  return (
    <>
      <button
        type="button"
        className="bt-action shrink-0"
        onClick={() => show(true)}
        aria-haspopup="dialog"
      >
        {inbox ? <GitFork size={14} /> : <History size={14} />}
        {inbox ? "Workflow requests" : "Run timeline"}
      </button>
      {open && (
        <Modal title="Workflow timeline" variant="drawer" wide onClose={() => show(false)}>
          <Timeline key={environment} environment={environment} initial={workflow} inbox={inbox} />
        </Modal>
      )}
    </>
  );
}
