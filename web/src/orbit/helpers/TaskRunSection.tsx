import { isAtomCommandInterrupted, squashAtomCommandFailure } from "@orbit/client-runtime/state/runtime";
import { TrimmedNonEmptyString, type EnvironmentId, type ProjectId, type OrchestrationV2ThreadLaunchWorkspaceStrategy } from "@orbit/contracts";
import { useNavigate } from "@tanstack/react-router";
import { MessageSquareIcon, PlayIcon } from "lucide-react";
import { scopeThreadRef } from "@orbit/client-runtime/environment";
import { useCallback, useState } from "react";

import { Button } from "../../components/ui/button";
import { openCommandPalette } from "../../commandPaletteBus";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useProjects, useThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrbitApi, useOrbitQuery, type OrbitApi, type Task } from "../api";
import { Section, StatusDot } from "../ui";
import { ErrorLine, Field, SelectInput } from "./controls";
import { useClientSettings } from "../../hooks/useSettings";
import { pickRecall } from "./memoryRecall";
import { categoryOf, modelForTask } from "./taskCategory";
import { isWorkspaceBusy, OWN_WORKTREE_STRATEGY, runView, taskRunPrompt } from "./taskRun";
import { TaskRunChanges } from "./TaskRunChanges";
import { TaskRunReview } from "./TaskRunReview";
import { RunSkills } from "../knowledge/RunSkills";
import { TaskVerify } from "./TaskVerify";
import { useTaskRunRevision } from "./useTaskRunRevision";

// ADR-077. The Run button of a task: it starts one chat thread for the agent of the task. The state is the state of that thread.

export interface TaskRunSectionProps {
  readonly task: Task;
  readonly sourceRunId?: string | undefined;
  readonly agentName: string | null;
  readonly onApproveWork?: (() => void | Promise<void>) | undefined;
}

/** Run, and the last run of a task. It needs an agent on the task and a project to work in. */
export function TaskRunSection({ task, agentName, sourceRunId, onApproveWork }: TaskRunSectionProps) {
  const environmentId = usePrimaryEnvironmentId();
  if (environmentId === null) {
    return (
      <Section title="Run">
        <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">Orbit has no environment to run in yet.</p>
      </Section>
    );
  }
  if (sourceRunId) return <SourceRun task={task} environmentId={environmentId} runId={sourceRunId} />;
  if (task.agentId === null) {
    return (
      <Section title="Run">
        <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">Give this task an agent to run it.</p>
      </Section>
    );
  }
  return <RunPanel task={task} agentId={task.agentId} agentName={agentName} environmentId={environmentId} onApproveWork={onApproveWork} />;
}

function SourceRun({ task, environmentId, runId }: {
  readonly task: Task;
  readonly environmentId: EnvironmentId;
  readonly runId: string;
}) {
  const result = useEnvironmentQuery(serverEnvironment.taskRuns({ environmentId, input: {} }));
  const runs = result.data?.runs;
  const run = runs?.find((row) => row.id === runId && row.taskId === task.id);
  return run && runs ? (
    <TaskRunReview key={run.id} environmentId={environmentId} run={run} runs={runs} taskTitle={task.title} sourceOnly failed={false} />
  ) : (
    <Section title="Source run">
      <p role="status">{result.error || (runs ? "This source run is unavailable." : "Loading the source run…")}</p>
    </Section>
  );
}

function RunPanel({
  task,
  agentId,
  agentName,
  environmentId,
  onApproveWork,
}: {
  readonly task: Task;
  readonly agentId: string;
  readonly agentName: string | null;
  readonly environmentId: EnvironmentId;
  readonly onApproveWork?: (() => void | Promise<void>) | undefined;
}) {
  const navigate = useNavigate();
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const [projectId, setProjectId] = useState<string>("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // ADR-111: work in its own worktree. Set by the checkbox, or offered after the project folder was busy.
  const categoryModels = useClientSettings((settings) => settings.categoryModels);
  const useMemoryInRuns = useClientSettings((settings) => settings.useMemoryInRuns);
  const api = useOrbitApi();
  const [ownWorktree, setOwnWorktree] = useState(false);
  const [folderBusy, setFolderBusy] = useState(false);
  const start = useAtomCommand(serverEnvironment.startTaskRun, { label: "task run start" });
  const runs = useEnvironmentQuery(serverEnvironment.taskRuns({ environmentId, input: {} }));
  const loadSouls = useCallback((api: OrbitApi) => api.helpers.soulVersions(agentId), [agentId]);
  const soulQuery = useOrbitQuery(["agents"], loadSouls);
  const latest = runs.data?.runs.find((r) => r.taskId === task.id) ?? null;
  const shell = useThreadShell(latest ? { environmentId, threadId: latest.threadId } : null);
  const laterRunInChat = latest && runs.data?.runs.find((run) => run.threadId === latest.threadId)?.id !== latest.id;
  const view = latest ? (
    laterRunInChat
      ? runView(task.state === "failed" ? "failed" : task.state === "held" ? "interrupted" : "completed", false)
      : runView(shell?.source.status, shell !== null && (shell.hasPendingApprovals || shell.hasPendingUserInput))
  ) : null;
  const selectedProjectId = projectId || latest?.projectId || projects[0]?.id;
  const chosen = projects.find((project) => project.id === selectedProjectId) ?? null;
  const existingCheckout: OrchestrationV2ThreadLaunchWorkspaceStrategy =
    shell?.worktreePath
      ? { type: "existing_worktree", worktreePath: TrimmedNonEmptyString.make(shell.worktreePath) }
      : { type: "root" };
  const checkoutResolved = !latest || chosen?.id !== latest.projectId || shell !== null;
  const { revisionPending, requestChanges } = useTaskRunRevision(environmentId, latest, task.title, runs.refresh);
  const reviewingRevision = revisionPending || (latest?.revisesRunId !== undefined && view?.active === true);
  const reviewReady = latest && !revisionPending && view && !view.active && (view.tone === "success" || view.tone === "danger");

  const run = async (isolated: boolean) => {
    if (chosen === null || busy || !checkoutResolved) return;
    setBusy(true);
    setProblem(null);
    setFolderBusy(false);
    const categoryModel = modelForTask(task.labels, categoryModels);
    // ADR-116: only when the owner turned it on. A memory that cannot be read gives no block, and the run still starts.
    const memory = useMemoryInRuns ? pickRecall(await api.memory.list().catch(() => []), `${task.title}\n${task.detail}`).block : "";
    // The list is newest first, so the current soul is the first item.
    const soul = soulQuery.status === "ready" ? (soulQuery.data[0]?.text ?? null) : null;
    const result = await start({
      environmentId,
      input: {
        taskId: task.id,
        agentId,
        projectId: chosen.id as ProjectId,
        title: task.title,
        taskBrief: task.detail ?? "",
        taskKind: categoryOf(task.labels) ?? undefined,
        prompt: taskRunPrompt({ agentName, soul, title: task.title, detail: task.detail, memory }),
        ...(isolated
          ? { workspaceStrategy: OWN_WORKTREE_STRATEGY }
          : latest && chosen.id === latest.projectId
            ? { workspaceStrategy: existingCheckout }
            : {}),
        // ADR-115: the model that the owner chose for the kind of this task. No kind, or no model for it: the project default.
        ...(categoryModel === undefined ? {} : { modelSelection: categoryModel }),
      },
    });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result as never)) {
      const cause = squashAtomCommandFailure(result as never);
      setFolderBusy(isWorkspaceBusy(cause));
      setProblem(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    runs.refresh();
  };

  return (
    <>
      {reviewReady && (
        <TaskRunReview
          key={latest.id}
          environmentId={environmentId}
          run={latest}
          runs={runs.data?.runs ?? []}
          failed={view.tone === "danger"}
          taskTitle={task.title}
          onApprove={task.state === "needs-you" && view.tone === "success" ? onApproveWork : undefined}
          onRequestChanges={latest.agentId && (task.state === "needs-you" || task.state === "failed") ? requestChanges : undefined}
        />
      )}
      <Section title="Run">
        {latest && !reviewReady && <RunSkills context={latest.skillContext} />}
        {reviewingRevision && <p role="status" className="text-sm text-muted-foreground">Changes requested. The agent is revising this checkout.</p>}
        <div className="flex flex-wrap items-end gap-2">
          {projects.length > 1 ? (
            <Field label="Project" htmlFor="task-run-project">
              <SelectInput id="task-run-project" value={chosen?.id ?? ""} className="w-48" onChange={(event) => setProjectId(event.target.value)}>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.title}
                  </option>
                ))}
              </SelectInput>
            </Field>
          ) : null}
          <Button size="orbit" variant="default" disabled={chosen === null || !checkoutResolved || busy || reviewingRevision || (view?.active ?? false)} onClick={() => void run(ownWorktree)}>
            <PlayIcon aria-hidden />
            {latest ? "Run again" : "Run"}
          </Button>
          <label className="flex h-8 items-center gap-2 text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
            <input type="checkbox" checked={ownWorktree} onChange={(event) => setOwnWorktree(event.target.checked)} />
            In its own worktree
          </label>
          {latest ? (
            <Button
              size="orbit"
              variant="outline"
              onClick={() => void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId: latest.threadId } })}
            >
              <MessageSquareIcon aria-hidden />
              Open chat
            </Button>
          ) : null}
        </div>
        {chosen === null ? (
          <p className="flex items-center gap-2 text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
            Add a project to run tasks.
            <Button size="orbit" variant="outline" onClick={() => openCommandPalette({ open: "add-project" })}>
              Add project
            </Button>
          </p>
        ) : null}
        {view ? <StatusDot tone={view.tone} label={view.label} /> : null}
        {latest && shell && view?.tone === "success" ? <TaskVerify environmentId={environmentId} task={task} projectId={latest.projectId} workspaceStrategy={existingCheckout} /> : null}
        {latest && runs.data?.runs.filter((run) => run.threadId === latest.threadId).length === 1
          ? <TaskRunChanges environmentId={environmentId} threadId={latest.threadId} active={view?.active ?? false} />
          : null}
        <ErrorLine>{problem ?? runs.error}</ErrorLine>
        {folderBusy ? (
          <div>
            <Button size="orbit" variant="outline" disabled={busy} onClick={() => void run(true)}>
              Run in its own worktree
            </Button>
          </div>
        ) : null}
      </Section>
    </>
  );
}
