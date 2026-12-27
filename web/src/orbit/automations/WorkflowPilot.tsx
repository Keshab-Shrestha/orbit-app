import { runUiTask } from "~/lib/runUiTask";
import { randomUUID } from "~/lib/utils";
import { useEffect, useState } from "react";
import {
  requirementsForStep,
  type PilotModel,
  type PilotLimits,
  type PilotReport,
  type WorkflowIdea,
} from "@orbit/shared/workflowPlan";
import type { ProjectImpact } from "@orbit/shared/operation";
import type { WorkflowStep } from "../api/types";
import { Button } from "../../components/ui/button";
import { ImpactReport } from "./ProjectImpact";
import { operationRequest } from "./operationFeed";
import { discoveryRequest } from "./WorkflowDiscovery";
import { timing } from "./workflowReview";

const input =
  "mt-1 block w-full rounded-md border border-border bg-background/60 px-2 py-1.5 text-sm text-foreground";
type Catalog = {
  match?: string;
  models: (PilotModel & { isolated: boolean })[];
  generators: { id: string; label: string }[];
};
const modelKey = (m: PilotModel) => m.instanceId + " · " + m.model;
export type PriorTrial = {
  idea: WorkflowIdea;
  model: PilotModel | null;
  manual: number;
  effort: number;
  limits: PilotLimits;
  write: boolean;
  id: string;
};
export function WorkflowPilot({
  idea,
  steps,
  blocker,
  save,
  busy,
  setBusy,
  prior,
}: {
  prior?: PriorTrial | undefined;
  idea: WorkflowIdea;
  steps: readonly WorkflowStep[];
  blocker: string | null;
  save: (id: string) => Promise<void>;
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const [catalog, setCatalog] = useState<Catalog>();
  const [generator, setGenerator] = useState("");
  const [apiModel, setApiModel] = useState("");
  const [live, setLive] = useState(prior?.model ? modelKey(prior.model) : "");
  const [write, setWrite] = useState(prior?.write ?? false);
  const [sample, setSample] = useState("");
  const [limits, setLimits] = useState(
    prior?.limits ?? { minutes: 30, tokens: 0, dollars: 0, perMillion: 0 },
  );
  const [error, setError] = useState("");
  const [approved, setApproved] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [record, setRecord] = useState<{ key: string; report: PilotReport; start: number }>();
  const [manual, setManual] = useState(prior ? String(prior.manual) : "");
  const [effort, setEffort] = useState("");
  const [preview, setPreview] = useState<{ key: string; impact: ProjectImpact }>();
  const base = { prior: prior?.id, project: idea.project, idea: idea.id, version: idea.version };
  useEffect(() => {
    const controller = new AbortController();
    void discoveryRequest<Catalog>(
      { action: "options", idea: idea.id, project: idea.project },
      controller.signal,
    )
      .then((data) => {
        if (!controller.signal.aborted) setCatalog(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [idea.project, idea.id]);
  const outputs = steps.flatMap((step) => requirementsForStep(step.prompt).files);
  const selection = JSON.stringify(outputs);
  useEffect(() => {
    if (selection === "[]") return;
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        void operationRequest<ProjectImpact>(
          { action: "impact", project: idea.project, paths: JSON.parse(selection) },
          controller.signal,
        )
          .then((impact) => {
            if (!controller.signal.aborted) setPreview({ key: selection, impact });
          })
          .catch((e) => {
            if (!controller.signal.aborted) setError(e.message);
          }),
      350,
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [selection, idea.project]);
  const isolated = catalog?.models.filter((m) => m.isolated) ?? [];
  const api = catalog?.generators.find((g) => "api:" + g.id === generator);
  const selected = api
    ? { instanceId: api.id, model: apiModel.trim() }
    : isolated.find((m) => modelKey(m) === generator);
  const pinned = catalog?.models.find((m) => modelKey(m) === live);
  const trial = {
    ...limits,
    write,
    sample,
    generator: selected,
    model: pinned ?? null,
    steps: steps.map((s) => ({ agentId: s.agentId, prompt: s.prompt.trim() })),
  };
  const key = JSON.stringify(trial);
  const current = record?.key === key ? record : undefined;
  const report = current?.report;
  const impact = preview?.key === selection ? preview.impact : null;
  const issue =
    blocker ||
    (live && !pinned
      ? "The previous model is unavailable. Choose a live model."
      : !selected?.model
        ? "Choose a sample model."
        : !sample.trim()
          ? "Provide one sample."
          : outputs.length && !write
            ? "Approve the declared file access or remove the outputs."
            : outputs.length && !impact
              ? "Waiting for the change preview."
              : impact?.unavailable ||
                (steps.some((s) => s.prompt.includes("{item}"))
                  ? "Fill in the item for this workflow."
                  : steps.some(
                        (s) => !requirementsForStep(s.prompt).checks.some((c) => c.length >= 8),
                      )
                    ? "Include an Orbit check line for every step."
                    : limits.dollars && !limits.perMillion
                      ? "Enter a cost per million tokens."
                      : null));
  const improved = !!report?.passed && Number(effort) > 0 && Number(manual) > Number(effort);
  async function run(accept: boolean) {
    if (
      busy ||
      issue ||
      (!accept && approved !== key) ||
      (accept && (!report || !improved || !reviewed))
    )
      return;
    setBusy(true);
    setError("");
    await runUiTask(async () => {
      if (accept && report) {
        await discoveryRequest({
          ...base,
          action: "accept",
          approved: true,
          trial,
          id: report.id,
          manual: Number(manual),
          effort: Number(effort),
          quality: reviewed,
        });
        await save(report.id);
      } else {
        setReviewed(false);
        setEffort("");
        setRecord(undefined);
        setApproved("");
        const result = await discoveryRequest<PilotReport>({
          ...base,
          action: "pilot",
          approved: true,
          trial,
          id: randomUUID(),
        });
        setRecord({ key, report: result, start: performance.now() });
      }
    }, (cause) => {
      setError(cause instanceof Error ? cause.message : "Could not complete the pilot.");
    }, () => {
      setBusy(false);
    });
  }
  return (
    <div className="grid gap-3 text-xs leading-relaxed">
      <h3 className="text-sm font-medium">Access and stopping rules</h3>
      <label>
        Model for saved runs
        <select className={input} value={live} onChange={(e) => setLive(e.target.value)}>
          <option value="">Project routing</option>
          {catalog?.models.map((m) => (
            <option key={modelKey(m)} value={modelKey(m)}>
              {modelKey(m)}
              {catalog?.match === m.model ? " · Verified source model" : ""}
            </option>
          ))}
        </select>
      </label>
      <p>
        Steps run in order and stop on a failed check. Orbit asks before steps it flags for external
        actions or browser access. Add “Orbit approval: required” on its own line to require
        confirmation for any other step. Automatic starts stay off.
      </p>
      {!!outputs.length && (
        <>
          {impact && (
            <details>
              <summary className="cursor-pointer">
                Preview {outputs.length} declared outputs
                {impact.writers.length ? " · Active writers" : ""}
              </summary>
              <ImpactReport report={impact} />
            </details>
          )}
          <label>
            <input type="checkbox" checked={write} onChange={(e) => setWrite(e.target.checked)} />{" "}
            Allow file steps on live runs using the agents’ existing access
          </label>
        </>
      )}
      <div className="grid grid-cols-2 gap-2">
        {(
          [
            ["minutes", "Minutes"],
            ["tokens", "Tokens"],
            ["dollars", "Estimated cost ($)"],
            ["perMillion", "Rate ($ per million tokens)"],
          ] as const
        ).map(([k, label]) => (
          <label key={k}>
            {label}
            <input
              className={input}
              type="number"
              min={k === "minutes" ? 1 : 0}
              step={k === "minutes" || k === "tokens" ? 1 : "any"}
              value={limits[k]}
              onChange={(e) => setLimits({ ...limits, [k]: Number(e.target.value) })}
            />
          </label>
        ))}
      </div>
      <p className="text-muted-foreground">
        Live limits apply before each step. Zero turns off a token or cost limit. Missing usage
        stops the next metered step. An active step can exceed these limits.
      </p>
      <h3 className="text-sm font-medium">Isolated sample</h3>
      <label>
        Tool-free sample model
        <select className={input} value={generator} onChange={(e) => setGenerator(e.target.value)}>
          <option value="">Choose model</option>
          {isolated.map((m) => (
            <option key={modelKey(m)} value={modelKey(m)}>
              {modelKey(m)}
              {catalog?.match === m.model ? " · Verified source model" : ""}
            </option>
          ))}
          {catalog?.generators.map((g) => (
            <option key={g.id} value={"api:" + g.id}>
              {g.label} · Text API
            </option>
          ))}
        </select>
      </label>
      {api && (
        <label>
          Text model ID
          <input
            className={input}
            maxLength={300}
            value={apiModel}
            onChange={(e) => setApiModel(e.target.value)}
          />
        </label>
      )}
      {catalog && !isolated.length && !catalog.generators.length && (
        <p>Enable Claude Code or a text generator in Providers to run a tool-free sample.</p>
      )}
      <label>
        One representative input
        <textarea
          rows={5}
          maxLength={12000}
          className={input}
          value={sample}
          onChange={(e) => setSample(e.target.value)}
          placeholder="Paste a short sample with private details removed."
        />
      </label>
      <p>
        The selected model receives the step instructions, sample and previous step result. It
        proposes changes as text without project access or agent tools. This checks the instructions
        only. Live agents, skills and file writes still need verification.
      </p>
      <label>
        <input
          type="checkbox"
          checked={approved === key}
          onChange={(e) => setApproved(e.target.checked ? key : "")}
        />{" "}
        Approve one sample of up to {steps.length} model calls, billed by the provider. The sample
        has a {Math.min(10, limits.minutes)} minute time limit. Live token and cost limits do not
        apply.
      </label>
      {issue && <p className="text-muted-foreground">{issue}</p>}
      <Button
        size="orbit"
        variant="outline"
        disabled={!!issue || busy || approved !== key}
        onClick={() => void run(false)}
      >
        {busy ? "Working…" : report ? "Run another sample" : "Run approved sample"}
      </Button>
      {error && <p role="alert">{error}</p>}
      {report && current && (
        <>
          <h3 className="text-sm font-medium">
            {report.passed ? "Review sample findings" : "Sample stopped · revise the steps"}
          </h3>
          {report.results.map((r, i) => (
            <details key={i} open={r.blocked} className="rounded-lg border border-border p-2">
              <summary className="cursor-pointer">
                Step {i + 1} · {r.blocked ? "Unresolved" : "Findings returned"}
              </summary>
              <p className="my-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{r.result}</p>
              {r.findings.map((f, j) => (
                <p key={j}>
                  {j + 1}. {f}
                </p>
              ))}
            </details>
          ))}
          <p>
            Sample elapsed · {timing(report.elapsed)}. Historical average ·{" "}
            {idea.elapsed === null ? "Unknown" : timing(idea.elapsed)}{" "}
            {idea.kind === "batch" ? "per batch item" : "per run"}.{" "}
            {idea.review !== null &&
              (idea.kind === "batch" ? "Reviewer runtime" : "Time until last task update") +
                " · " +
                timing(idea.review) +
                "."}
          </p>
          <p>
            Compare hands-on time for equivalent work. A text sample excludes live execution. Sample
            token usage is unavailable.
          </p>
          {report.passed && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <label>
                  Manual effort (seconds)
                  <input
                    type="number"
                    className={input}
                    min="1"
                    value={manual}
                    onChange={(e) => setManual(e.target.value)}
                  />
                </label>
                <label>
                  Sample effort (seconds)
                  <input
                    type="number"
                    className={input}
                    min="1"
                    value={effort}
                    onChange={(e) => setEffort(e.target.value)}
                  />
                </label>
              </div>
              <button
                className="justify-self-start text-[var(--orbit-live)]"
                onClick={() =>
                  setEffort(
                    String(Math.max(1, Math.round((performance.now() - current.start) / 1000))),
                  )
                }
              >
                Use elapsed review time
              </button>
              {manual && effort && (
                <p>
                  {improved
                    ? "Reported effort fell by " + (Number(manual) - Number(effort)) + " seconds."
                    : "No measured time saving. Revise the draft and try again."}
                </p>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={reviewed}
                  onChange={(e) => setReviewed(e.target.checked)}
                />{" "}
                I checked every finding against the manual result. Quality is at least as good.
              </label>
              <Button
                size="orbit"
                disabled={!reviewed || !improved || busy || !!issue}
                onClick={() => void run(true)}
              >
                {prior
                  ? "Replace steps and turn off automatic starts"
                  : "Keep workflow for manual use"}
              </Button>
            </>
          )}
        </>
      )}
    </div>
  );
}
