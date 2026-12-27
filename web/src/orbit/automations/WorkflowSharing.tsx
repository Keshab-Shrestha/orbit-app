import { runUiTask } from "~/lib/runUiTask";
import { useState, useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AuthOrchestrationOperateScope } from "@orbit/contracts";
import type { WorkflowIdea, TransferReview, MethodResults } from "@orbit/shared/workflowPlan";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { discoveryRequest } from "./workflowRequest";
import { offerWorkflow } from "./workflowHandoff";
import { timing } from "./workflowReview";

const action = "text-xs font-medium text-[var(--orbit-live)] hover:underline disabled:opacity-50";
const date = (time: number) => new Date(time).toLocaleDateString();
export function MethodInfo({ idea }: { idea: WorkflowIdea }) {
  const projects = useProjects();
  const env = usePrimaryEnvironmentId();
  const entry = idea.transfer;
  if (!entry) return null;
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p>
        From{" "}
        {projects.find((p) => p.environmentId === env && p.id === entry.origin)?.title ??
          "original project"}{" "}
        · {entry.verified} verified · Last success {date(entry.last)} · Valid through{" "}
        {date(entry.expires)}
      </p>
      <p>
        {entry.stages.join(" → ")} ·{" "}
        {entry.writes ? "Review local outputs and write access" : "Read-only"}
        {entry.approval ? " · Step approval required" : ""}
      </p>
      <p>
        {idea.steps.some((s) => !s.agentId)
          ? "Choose available agents. "
          : entry.trained
            ? "Matching local skills available. "
            : "Review local agent assignments. "}
        {entry.modelMatch ? "Matching enabled model available. " : "Choose a local model. "}Review
        project rules and approve a local sample before saving.
      </p>
    </div>
  );
}
function Outcomes({ label, value }: { label: string; value: MethodResults }) {
  return (
    <p>
      {label} ·{" "}
      {value.runs ? (
        <>
          {value.passed}/{value.runs} verified · {value.runs - value.passed} failed
          {value.elapsed !== null && (
            <>
              {" "}
              · {timing(value.elapsed)} average ·{" "}
              {value.tokens === null
                ? "Tokens unavailable"
                : value.tokens.toLocaleString() + " tokens per run"}{" "}
              ·{" "}
              {value.retries === null ? "Continuations unknown" : value.retries + " continuations"}
            </>
          )}
        </>
      ) : (
        "No comparable runs"
      )}
    </p>
  );
}

export function WorkflowSharing({
  project,
  prior,
  workflow,
}: {
  project: string;
  prior: string;
  workflow: string;
}) {
  const env = usePrimaryEnvironmentId();
  const projects = useProjects().filter((p) => p.environmentId === env && p.id !== project);
  const [open, setOpen] = useState(false);
  const [destination, setDestination] = useState("");
  const [data, setData] = useState<TransferReview>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const key = JSON.stringify({ project, prior, workflow, ...(destination ? { destination } : {}) });
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setData(undefined);
    setError("");
    void discoveryRequest<TransferReview>(
      { ...JSON.parse(key), action: "transfers" },
      controller.signal,
    )
      .then((r) => {
        if (!controller.signal.aborted) setData(r);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [open, key, refresh]);
  async function update(id?: string) {
    setBusy(true);
    setError("");
    await runUiTask(async () => {
      await discoveryRequest(
        id
          ? { action: "withdraw", id, project, prior, workflow }
          : {
              ...JSON.parse(key),
              action: "share",
              version: data?.preview?.version,
              approved: true,
            },
      );
      setData(undefined);
      setDestination("");
      setRefresh((n) => n + 1);
    }, (e) => {
      setError(e instanceof Error ? e.message : "Refresh and review this approval.");
    }, () => {
      setBusy(false);
    });
  }
  return (
    <details
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="space-y-2 rounded-lg border border-border p-2 text-xs"
    >
      <summary className="cursor-pointer font-medium text-[var(--orbit-live)]">
        Cross-project learning
      </summary>
      <p>
        Share a general procedure for up to 90 days. Source prompts, files, project facts and
        permissions stay here.
      </p>
      <label className="block">
        Destination
        <select
          className="mt-1 block w-full rounded-md border border-border bg-background px-2 py-1.5"
          disabled={busy}
          value={destination}
          onChange={(e) => {
            setData(undefined);
            setDestination(e.target.value);
          }}
        >
          <option value="">Choose another project</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Checking evidence…</p>}
      {data?.preview && (
        <>
          <MethodInfo idea={data.preview} />
          {data.preview.steps.map((s, i) => (
            <p className="whitespace-pre-wrap" key={i}>
              {i + 1}. {s.prompt}
            </p>
          ))}
          {!data.issue &&
            !data.links.some((l) => l.destination === destination && !l.withdrawn) && (
              <button
                type="button"
                className={action}
                disabled={busy}
                onClick={() => void update()}
              >
                Approve for {projects.find((p) => p.id === destination)?.title}
              </button>
            )}
        </>
      )}
      {data?.issue && <p role="status">{data.issue}</p>}
      {data?.links.map((l) => (
        <div className="space-y-1 border-t border-border pt-2" key={l.id}>
          <p className="font-medium">
            {projects.find((p) => p.id === l.destination)?.title ?? "Unavailable project"} ·{" "}
            {date(l.issued)} · {l.status}
          </p>
          <Outcomes label="Before sharing" value={l.before} />
          <Outcomes label="With this method" value={l.after} />
          {!l.withdrawn && (
            <button
              type="button"
              className={action}
              disabled={busy}
              onClick={() => void update(l.id)}
            >
              Withdraw sharing
            </button>
          )}
        </div>
      ))}
      {!!data?.links.length && (
        <p className="text-muted-foreground">
          Up to 20 runs per group. Earlier local runs use the same stage sequence. Averages and
          continuations cover successful runs. Withdrawal blocks future steps.
        </p>
      )}
      <button
        type="button"
        className={action}
        disabled={busy}
        onClick={() => setRefresh((n) => n + 1)}
      >
        Refresh
      </button>
    </details>
  );
}

export function ProjectMethods({ project, query }: { project: string; query: string }) {
  const env = usePrimaryEnvironmentId();
  const allowed = useEnvironmentScope(env, AuthOrchestrationOperateScope);
  const navigate = useNavigate();
  const [ideas, setIdeas] = useState<WorkflowIdea[]>([]);
  useEffect(() => {
    if (!allowed || !env) return;
    const controller = new AbortController();
    void discoveryRequest<{ ideas: WorkflowIdea[] }>(
      { action: "methods", project },
      controller.signal,
    )
      .then((r) => {
        if (!controller.signal.aborted)
          setIdeas(r.ideas.filter((i) => !i.dismissed && i.project === project));
      })
      .catch(() => {
        if (!controller.signal.aborted) setIdeas([]);
      });
    return () => controller.abort();
  }, [allowed, env, project]);
  if (!ideas.length || !env || !allowed) return null;
  const terms = new Set(
    query
      .toLowerCase()
      .match(/[a-z]{4,}/g)
      ?.map((w) => w.slice(0, 5)),
  );
  const score = (i: WorkflowIdea) =>
    i.transfer?.stages.filter((s) => terms.has(s.toLowerCase().slice(0, 5))).length ?? 0;
  const ranked = ideas.slice().sort((a, b) => score(b) - score(a));
  return (
    <details className="space-y-2 text-xs">
      <summary className="cursor-pointer text-[var(--orbit-live)]">
        {score(ranked[0]!) ? "Related workflows" : "Shared workflows"} · {ideas.length}
      </summary>
      {ranked.map((idea) => (
        <div className="space-y-1 rounded-lg border border-border p-2" key={idea.id}>
          <MethodInfo idea={idea} />
          <button
            type="button"
            className={action}
            onClick={() => {
              offerWorkflow({ project, environment: env, name: idea.name, text: idea.name, idea });
              void navigate({ to: "/orbit/automations", search: { tab: "workflows" } });
            }}
          >
            Review draft
          </button>
        </div>
      ))}
    </details>
  );
}
