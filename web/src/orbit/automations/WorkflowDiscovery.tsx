import { runUiTask } from "~/lib/runUiTask";
import { MethodInfo } from "./WorkflowSharing";
import { discoveryRequest } from "./workflowRequest";
export { discoveryRequest } from "./workflowRequest";
import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AuthOrchestrationOperateScope } from "@orbit/contracts";
import {needsCheckpoint, type WorkflowIdea } from "@orbit/shared/workflowPlan";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { offerWorkflow } from "./workflowHandoff";
import { timing } from "./workflowReview";
import type { Agent, WorkflowRunRecord } from "../api/types";
import { Modal } from "../helpers/Modal";
import { Section } from "../ui";

const action = "text-xs font-medium text-[var(--orbit-live)] hover:underline disabled:opacity-50";
export function PendingConsent({
  project,
  run,
  agents,
}: {
  project: string;
  run: WorkflowRunRecord;
  agents: readonly Agent[];
}) {
  const [index, setIndex] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const request = JSON.stringify({
    project,
    id: run.id,
    steps: run.executedSteps?.map((s) => ({ agentId: s.agentId, prompt: s.prompt })),
  });
  useEffect(() => {
    if (run.paused || busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (!document.hidden) {
        try {
          const data = await discoveryRequest<{ index: number | null }>(
            { ...JSON.parse(request), action: "waiting" },
            controller.signal,
          );
          if (!controller.signal.aborted) {
            setIndex(data.index);
            setError("");
          }
        } catch (e) {
          if (!controller.signal.aborted) setError("Could not refresh step approval.");
        }
      }
      if (!controller.signal.aborted) timer = setTimeout(() => void check(), 5000);
    };
    void check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [request, reload, run.paused, busy]);
  async function choose(approved: boolean) {
    if (busy || index === null) return;
    setBusy(true);
    await runUiTask(async () => {
      await discoveryRequest({ ...JSON.parse(request), action: "decide", index, approved });
      setIndex(null);
      setReload((r) => r + 1);
    }, (e) => {
      setError(e instanceof Error ? e.message : "Refresh workflow approval.");
    }, () => {
      setBusy(false);
    });
  }
  if (run.paused) return null;
  const step = index === null ? null : run.executedSteps?.[index];
  return step && index !== null ? (
    <div className="basis-full space-y-1 text-xs">
      <p>
        Step {index + 1} · {agents.find((a) => a.id === step.agentId)?.name} · {needsCheckpoint(step.prompt)?"Owner checkpoint":"Possible external action or browser access"}
      </p>
      {needsCheckpoint(step.prompt)&&<p>Approve once when the condition is met. To skip only this branch, use Cancel branch {index+1} in the run controls and review the affected steps.</p>}
      <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words font-sans">
        {step.prompt}
      </pre>
      <button className={action} disabled={busy} onClick={() => void choose(true)}>
        Approve this step once
      </button>
      <button className="ml-3" disabled={busy} onClick={() => void choose(false)}>
        Stop workflow
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  ) : error ? (
    <p role="alert" className="text-xs">
      {error}
    </p>
  ) : null;
}
export function Discovery({
  agents,
  open,
}: {
  agents: readonly Agent[];
  open?: (idea: WorkflowIdea) => void;
}) {
  const env = usePrimaryEnvironmentId();
  const allowed = useEnvironmentScope(env, AuthOrchestrationOperateScope);
  const projects = useProjects();
  const navigate = useNavigate();
  const [data, setData] = useState<WorkflowIdea[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const [visible, setVisible] = useState(false);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    if (!allowed || !env) return;
    const controller = new AbortController();
    setBusy(true);
    setError("");
    void discoveryRequest<{ ideas: WorkflowIdea[] }>({ action: "list" }, controller.signal)
      .then((r) => {
        if (!controller.signal.aborted) setData(r.ideas);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [allowed, env, version]);
  if (!env || !allowed) return null;
  const project = (id: string) => projects.find((p) => p.environmentId === env && p.id === id);
  const ideas = data.filter((i) => project(i.project));
  const active = ideas.filter((i) => !i.dismissed);
  const toggle = async (idea: WorkflowIdea) => {
    setBusy(true);
    setError("");
    await runUiTask(async () => {
      await discoveryRequest({
        action: idea.dismissed ? "restore" : "dismiss",
        project: idea.project,
        idea: idea.id,
      });
      setData((all) => all.map((r) => (r.id === idea.id ? { ...r, dismissed: !r.dismissed } : r)));
    }, (e) => {
      setError(e instanceof Error ? e.message : "Could not save your choice.");
    }, () => {
      setBusy(false);
    });
  };
  const content = (
    <div className="grid gap-3 text-sm">
      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
        <span>Local repeats · 30 days · Approved shared workflows · Up to 90 days</span>
        <button className={action} disabled={busy} onClick={() => setVersion((v) => v + 1)}>
          Refresh
        </button>
        {ideas.length > active.length && (
          <button className={action} onClick={() => setHidden(!hidden)}>
            {hidden ? "Hide dismissed" : "Show dismissed"}
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {!active.length && !error && (
        <p className="text-xs text-muted-foreground">
          {busy ? "Looking for verified repeats…" : "No new recurring workflows yet."}
        </p>
      )}
      {ideas
        .filter((i) => hidden || !i.dismissed)
        .map((i) => (
          <div
            key={i.id}
            className="space-y-1.5 rounded-lg border border-border p-3 [overflow-wrap:anywhere]"
          >
            <p className="font-medium">{i.name}</p>
            <p className="text-xs text-muted-foreground">
              {project(i.project)?.title} ·{" "}
              {i.transfer
                ? "Approved for local review"
                : i.count + " verified · " + i.corrections + " with corrections or retries"}{" "}
              · {i.rejected} rejected or failed
            </p>
            {i.transfer && <MethodInfo idea={i} />}
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer">Why this suggestion?</summary>
              <p>
                {i.transfer
                  ? "Approved procedure with verified source runs"
                  : i.kind === "batch"
                    ? "Repeated batch instructions and criteria"
                    : "Similar task titles and step order"}{" "}
                · {i.recent.map((at) => new Date(at).toLocaleDateString()).join(", ")}
              </p>
              <p>
                {i.steps
                  .map((s) => agents.find((a) => a.id === s.agentId)?.name ?? "Unavailable agent")
                  .join(" → ")}
              </p>
              <p>
                {i.models.join(", ")}
                {i.skills.length ? " · Skills recorded · " + i.skills.join(", ") : ""}
              </p>
              <p>
                {i.elapsed === null
                  ? "Timing unavailable"
                  : timing(i.elapsed) +
                    " average" +
                    (i.kind === "batch" ? " per item" : " per run")}
                {i.tokens !== null ? " · " + i.tokens.toLocaleString() + " tokens" : ""}
              </p>
            </details>
            <div className="flex gap-3">
              {!i.dismissed && (
                <button
                  disabled={busy}
                  className={action}
                  onClick={() => {
                    setVisible(false);
                    if (open) {
                      open(i);
                      return;
                    }
                    offerWorkflow({
                      project: i.project,
                      environment: env,
                      name: i.name,
                      text: i.name,
                      idea: i,
                    });
                    void navigate({ to: "/orbit/automations", search: { tab: "workflows" } });
                  }}
                >
                  Review draft
                </button>
              )}
              <button
                className="text-xs text-muted-foreground hover:text-foreground"
                disabled={busy}
                onClick={() => void toggle(i)}
              >
                {i.dismissed ? "Restore" : "Dismiss"}
              </button>
            </div>
          </div>
        ))}
    </div>
  );
  if (!open) return ideas.length ? <Section title="Workflow suggestions">{content}</Section> : null;
  return (
    <>
      <button
        className={action}
        onClick={() => {
          setVisible(true);
          setVersion((v) => v + 1);
        }}
      >
        Workflow suggestions{active.length ? " · " + active.length : ""}
      </button>
      {visible && (
        <Modal variant="drawer" title="Workflow suggestions" onClose={() => setVisible(false)}>
          <div className="p-4">{content}</div>
        </Modal>
      )}
    </>
  );
}
