import {scopeThreadRef} from "@orbit/client-runtime/environment";
import {requiredChecks,runEvidence} from "@orbit/shared/runEvidence";
import {useThreadStatus,useThreadVisibleTurnItems} from "../../state/entities";
import { isAtomCommandInterrupted, squashAtomCommandFailure } from "@orbit/client-runtime/state/runtime";
import type { EnvironmentId, OrchestrationV2ThreadLaunchWorkspaceStrategy, ProjectId, ThreadId } from "@orbit/contracts";
import { useNavigate } from "@tanstack/react-router";
import { MessageSquareIcon, ShieldCheckIcon } from "lucide-react";
import { useCallback, useState } from "react";

import { randomUUID } from "~/lib/utils";

import { Button } from "../../components/ui/button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrbitApi, useOrbitQuery, type OrbitApi, type Task } from "../api";
import { StatusDot } from "../ui";
import { ErrorLine, Field, SelectInput } from "./controls";
import { criteriaOf, parseVerdict, parseVerifyLabels, verifyLabels, verifyPrompt, verifyToken } from "./runVerify";
import { taskRunPrompt } from "./taskRun";
import { useTaskRunViews } from "./useTaskRunViews";

// ADR-113. "Verify with a second agent": a new Board task, run by another agent in a new chat thread. The verdict is read from the
// last answer of that thread (see runVerify.ts). The agent that did the work is not asked.

export interface TaskVerifyProps {
  readonly environmentId: EnvironmentId;
  readonly task: Task;
  readonly projectId: ProjectId;
  readonly workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy;
}

function ReviewStatus({ environmentId, threadId, runtimeId, task, independent, verdict, changed }: {
  environmentId:EnvironmentId; threadId:ThreadId; runtimeId:string|undefined; task:Task; independent:boolean;
  verdict:ReturnType<typeof parseVerdict>; changed:boolean;
}) {
  const ref=scopeThreadRef(environmentId,threadId);
  const status=useThreadStatus(ref);
  const entries=useThreadVisibleTurnItems(ref).filter(e=>e.visibility==="local" && e.item.runId===runtimeId);
  const observed=runEvidence("done",entries,{required:requiredChecks(task.detail)});
  if (changed || entries.some(e=>e.item.type==="file_change")) return <StatusDot tone="warn" label="Stale · review again" />;
  if (!runtimeId || status!=="live") return <StatusDot tone="warn" label="Review evidence unavailable" />;
  if (observed?.blocked) return <StatusDot tone={observed.tone} label={observed.label} />;
  if (verdict.tone==="success" && (!independent || verdict.criteria.some(c=>!c.note.trim())))
    return <StatusDot tone="warn" label="Reported done" />;
  return <StatusDot tone={verdict.tone} label={verdict.label} />;
}

export function TaskVerify({ environmentId, task, projectId, workspaceStrategy }: TaskVerifyProps) {
  const api = useOrbitApi();
  const navigate = useNavigate();
  const views = useTaskRunViews();
  const start = useAtomCommand(serverEnvironment.startTaskRun, { label: "verify run start" });
  const load = useCallback((orbit: OrbitApi) => Promise.all([orbit.agents.list(), orbit.tasks.list()]), []);
  const data = useOrbitQuery(["agents", "tasks"], load);
  const [verifierId, setVerifierId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (data.status !== "ready") return null;
  const [agents, tasks] = data.data;
  // Another agent than the one that did the work, when the team has one.
  const verifier = agents.find((agent) => agent.id === verifierId) ?? agents.find((agent) => agent.id !== task.agentId) ?? agents[0] ?? null;
  const checks = tasks
    .map((candidate) => ({ candidate, ref: parseVerifyLabels(candidate.labels) }))
    .filter((entry) => entry.ref !== null && entry.ref.taskId === task.id)
    .sort((a, b) => b.candidate.createdAt.localeCompare(a.candidate.createdAt));
  const latest = checks[0] ?? null;
  const info = latest ? views.byTask.get(latest.candidate.id) : undefined;
  const checking = info?.view.active ?? false;

  const run = async () => {
    if (verifier === null || busy) return;
    setBusy(true);
    setProblem(null);
    const criteria = criteriaOf(task);
    const token = verifyToken(randomUUID());
    try {
      const created = await api.tasks.create({
        title: `Verify: ${task.title}`,
        detail: criteria.map((criterion, index) => `${index + 1}. ${criterion}`).join("\n"),
        agentId: verifier.id,
        labels: verifyLabels({ taskId: task.id, token, count: criteria.length }),
      });
      const prompt = `${taskRunPrompt({ agentName: verifier.name, soul: verifier.soul, title: `Verify: ${task.title}`, detail: "" })}\n\n${verifyPrompt({ title: task.title, criteria, token })}`;
      const result = await start({
        environmentId,
        input: { taskId: created.id, agentId: verifier.id, projectId, workspaceStrategy, title: created.title, prompt, taskBrief:task.detail, readOnly:true, runtimeMode:"approval-required",interactionMode:"plan" },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result as never)) {
        const cause = squashAtomCommandFailure(result as never);
        setProblem(cause instanceof Error ? cause.message : String(cause));
      }
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : String(cause));
    }
    // Not in `finally`: React Compiler cannot compile try/finally. The catch never throws.
    setBusy(false);
  };

  const verdict = latest?.ref && info && !info.view.active && info.view.tone === "success" ? parseVerdict(info.text, latest.ref) : null;

  return (
    <div className="flex flex-col gap-2" data-testid="task-verify">
      <div className="flex flex-wrap items-end gap-2">
        {agents.length > 1 ? (
          <Field label="Verifier" htmlFor="task-verify-agent">
            <SelectInput id="task-verify-agent" value={verifier?.id ?? ""} className="w-48" onChange={(event) => setVerifierId(event.target.value)}>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </SelectInput>
          </Field>
        ) : null}
        <Button size="orbit" variant="outline" disabled={verifier === null || busy || checking} onClick={() => void run()}>
          <ShieldCheckIcon aria-hidden />
          {latest ? "Verify again" : "Verify with a second agent"}
        </Button>
        {info ? (
          <Button
            size="orbit"
            variant="outline"
            onClick={() => void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId: info.run.threadId as ThreadId } })}
          >
            <MessageSquareIcon aria-hidden />
            Open chat
          </Button>
        ) : null}
      </div>
      {checking ? <StatusDot tone="live" label="Verifier is checking" /> : null}
      {latest && info && !checking && verdict === null ? <StatusDot tone="warn" label="Check did not finish well" /> : null}
      {verdict && latest && info ? (
        <div className="flex flex-col gap-1">
          <ReviewStatus environmentId={environmentId} threadId={info.run.threadId as ThreadId} runtimeId={info.runtimeId}
            task={task} independent={!!latest.candidate.agentId && latest.candidate.agentId!==task.agentId} verdict={verdict}
            changed={latest.candidate.detail!==criteriaOf(task).map((criterion,index)=>(index+1)+". "+criterion).join("\n") ||
              Date.parse(views.byTask.get(task.id)?.run.startedAt??"")>Date.parse(latest.candidate.createdAt)} />
          <ol className="m-0 flex list-decimal flex-col gap-0.5 pl-5 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
            {verdict.criteria.map((criterion, index) => (
              <li key={index}>
                {criteriaOf(task)[index] ?? `Criterion ${index + 1}`}: {criterion.status}
                {criterion.note ? ` - ${criterion.note}` : ""}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <ErrorLine>{problem}</ErrorLine>
    </div>
  );
}
