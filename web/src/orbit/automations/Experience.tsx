import { useState, useEffect } from "react";
import { Link } from "@tanstack/react-router";
import { type EnvironmentId } from "@orbit/contracts";
import {
  relatedMethods,
  reuseComparison,
  type Experience,
  type ExperienceReview,
  type OperationDetail,
  type Method,
} from "@orbit/shared/operation";
import { useProjects } from "../../state/entities";
import { operationRequest, refreshOperations } from "./operationFeed";
import { span } from "./OperationProgress";
import { offerWorkflow } from "./workflowHandoff";
import type { Agent } from "../api/types";

const action = "text-xs font-medium text-[var(--orbit-live)] hover:underline disabled:opacity-50";
const field =
  "mt-1 block w-full rounded-md border border-border bg-background/60 px-2 py-1.5 text-sm text-foreground";
const message = (e: unknown) => (e instanceof Error ? e.message : "Sharing unavailable.");
export function RelatedMethods({
  environment,
  project,
  query,
  agents,
  apply,
}: {
  environment: EnvironmentId;
  project: string;
  query: string;
  agents?: readonly Agent[];
  apply?: (m: Experience) => void;
}) {
  const projects = useProjects().filter((p) => p.environmentId === environment);
  const [methods, setMethods] = useState<Experience[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!project) return;
    const controller = new AbortController();
    void operationRequest<{ methods: Experience[] }>(
      { action: "methods", project },
      controller.signal,
    )
      .then((r) => {
        if (!controller.signal.aborted) setMethods(r.methods ?? []);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(message(e));
      });
    return () => controller.abort();
  }, [project]);
  const rows = relatedMethods(
    methods.filter((m) => m.destination === project),
    query,
  );
  if (!rows.length)
    return apply ? null : (
      <p>
        {error ||
          "Only methods approved for this project appear here. Share one from a verified batch report."}
      </p>
    );
  const count = rows.filter((r) => r.matches.length).length;
  return (
    <details className="space-y-2 text-xs">
      <summary className="cursor-pointer text-[var(--orbit-live)]">
        {count
          ? count + " related method" + (count === 1 ? "" : "s")
          : rows.length + " shared method" + (rows.length === 1 ? "" : "s")}
      </summary>
      {rows.map(({ method: m, matches }) => (
        <div key={m.id} className="space-y-1.5 rounded-lg border border-border p-2 break-words">
          <p className="font-medium">
            {m.name} · {projects.find((p) => p.id === m.project)?.title ?? "Source project"}
          </p>
          <p className="text-muted-foreground">
            {m.verified} independently verified · Approved{" "}
            {new Date(m.approved).toLocaleDateString()}
          </p>
          {matches.length > 0 && <p>Matches {matches.slice(0, 6).join(", ")}</p>}
          {m.conflict && (
            <p role="status">
              Different rules share this name. Compare instructions before choosing.
            </p>
          )}
          <p className="whitespace-pre-wrap">{m.instruction}</p>
          <p>{m.criteria}</p>
          {m.context && <p>Research or decision · {m.context}</p>}
          {agents && (
            <p>
              Previous team ·{" "}
              {[...m.workers, m.reviewer]
                .map((id) => agents.find((a) => a.id === id)?.name ?? "Unavailable")
                .join(", ")}
            </p>
          )}
          {m.models.length > 0 && <p>Suggested by verified results · {m.models.join(", ")}</p>}
          {m.restriction ? <p role="status">{m.restriction}</p> : apply ? (
            <button className={action} onClick={() => apply(m)}>
              Adapt this method
            </button>
          ) : (
            <Link
              className={action}
              to="/orbit/automations"
              search={{ tab: "workflows" }}
              onClick={() => offerWorkflow({ environment, project, text: m.name, batch: true })}
            >
              Review in Workflows
            </Link>
          )}
        </div>
      ))}
    </details>
  );
}
const labels = {
  name: "Method name",
  instruction: "General instructions",
  criteria: "Review criteria",
  context: "Research or decision (optional)",
};
function Share({ data, environment }: { data: OperationDetail; environment: EnvironmentId }) {
  const { summary: s } = data;
  const projects = useProjects().filter(
    (p) => p.environmentId === environment && p.id !== s.project,
  );
  const [review, setReview] = useState<ExperienceReview>();
  const [draft, setDraft] = useState<Method>();
  const [to, setTo] = useState("");
  const [decision, setDecision] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const existing = review?.links.find((l) => l.destination === to);
  async function request(action: string, key?: string) {
    setBusy(true);
    setStatus("");
    try {
      if (action !== "sharing") {
        await operationRequest({
          action,
          id: s.id,
          revision: s.revision,
          project: to,
          method: draft,
          decision,
          key,
        });
        setStatus(
          action === "publish"
            ? "Approved for this project."
            : "Sharing withdrawn. Existing reports are retained.",
        );
        setTo("");
        setDecision("");
        void refreshOperations();
      }
      const next = await operationRequest<ExperienceReview>({ action: "sharing", id: s.id });
      setReview(next);
      setDecision("");
      setDraft(next.draft);
    } catch (e) {
      setStatus(message(e));
    }
    setBusy(false);
  }
  return (
    <details
      className="space-y-2 text-xs"
      onToggle={(e) => {
        if (e.currentTarget.open && !busy) void request("sharing");
      }}
    >
      <summary className="cursor-pointer font-medium">Review project sharing</summary>
      {status && <p role="status">{status}</p>}
      {busy && <p>Checking evidence…</p>}
      {review && draft && (
        <fieldset disabled={busy} className="space-y-2">
          {review.links.map((link) => (
            <div key={link.id} className="space-y-1 rounded-md border border-border p-2">
              <p>
                {link.name} →{" "}
                {projects.find((p) => p.id === link.destination)?.title ?? "Unavailable project"} ·{" "}
                {link.uses} uses
              </p>
              {link.reason && <p>{link.reason}</p>}
              <button className={action} onClick={() => void request("withdraw", link.id)}>
                Withdraw sharing
              </button>
            </div>
          ))}
          <p>
            Review every field and remove private details. Only the text below, team, model and
            performance history are shared for 90 days. Chats, item lists and permissions stay here.
          </p>
          <label className="block">
            Share with
            <select className={field} value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">Choose project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </label>
          {to && (
            <>
              {review.decisions.length > 0 && (
                <label className="block">
                  Track a team decision locally. Summarize only the reusable rule below.
                  <select
                    className={field}
                    value={decision}
                    onChange={(e) => {
                      const key = e.target.value;
                      setDecision(key);
                      setDraft({ ...draft, context: "" });
                    }}
                  >
                    <option value="">No linked decision</option>
                    {review.decisions.map((d) => (
                      <option value={d.key} key={d.key}>
                        {d.text}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {(Object.keys(labels) as (keyof Method)[]).map((k) => (
                <label className="block" key={k}>
                  {labels[k]}
                  <textarea
                    className={field}
                    rows={k === "name" ? 1 : 2}
                    value={draft[k]}
                    maxLength={{ name: 100, instruction: 8000, criteria: 3000, context: 1000 }[k]}
                    onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
                  />
                </label>
              ))}
              {existing && (
                <p>Replacing this approval stops pending dispatches using the previous version.</p>
              )}
              {draft.instruction.length + draft.context.length + 2 > 8000 && (
                <p>Shorten the combined instructions and research to 7,998 characters.</p>
              )}
              <button
                className={action}
                disabled={
                  draft.instruction.length + draft.context.length + 2 > 8000 ||
                  !draft.name.trim() ||
                  !draft.instruction.trim() ||
                  !draft.criteria.trim()
                }
                onClick={() => void request("publish", existing?.id)}
              >
                {existing ? "Replace approval" : "Approve sharing"}
              </button>
            </>
          )}
        </fieldset>
      )}
    </details>
  );
}
export function ExperienceReport({
  data,
  environment,
  expand,
}: {
  data: OperationDetail;
  environment: EnvironmentId;
  expand: () => void;
}) {
  const s = data.summary;
  if (!data.spec.experience)
    return s.end && s.total === s.verified && s.total > 0 && data.spec.reviewer ? (
      <Share data={data} environment={environment} />
    ) : null;
  const delta = data.benchmark && reuseComparison(data.benchmark, s);
  const first = data.items[0];
  return (
    <div className="space-y-2 rounded-lg border border-border p-2 text-xs">
      <p className="font-medium">Adapted method · {s.verified} verified items</p>
      {data.benchmark?.local && <p className="text-muted-foreground">
        {data.benchmark.local.runs ? <>Earlier local batches · {data.benchmark.local.runs} similar runs · {data.benchmark.local.verified}/{data.benchmark.local.total} verified · {data.benchmark.local.blocked} blocked · {data.benchmark.local.retries} retries</> : "No comparable local batches before approval."}
        {" "}Current · {s.verified}/{s.total} verified · {s.blocked} blocked · {s.retries} retries
      </p>}
      {s.sampleReady && first && (
        <>
          <p className="whitespace-pre-wrap break-words">
            {first.item} · {first.answer}
          </p>
          <p>{first.proof}</p>
          <button disabled={s.paused} className={action} onClick={expand}>
            Approve sample and continue
          </button>
        </>
      )}
      {delta && (
        <p>
          Compared with {data.benchmark?.local ? "prior successful local batches" : "the source rate"} for {delta.items} items · {span(Math.abs(delta.elapsed))}{" "}
          {delta.elapsed >= 0 ? "faster" : "slower"}
          {delta.tokens === null
            ? " · token comparison unavailable"
            : " · " +
              Math.abs(delta.tokens).toLocaleString() +
              (delta.tokens >= 0 ? " fewer tokens" : " more tokens")}
          . Estimates include waiting time.
        </p>
      )}
    </div>
  );
}
