import { ImpactReport } from "./ProjectImpact";
import { ProjectMacWorkflow } from "../computer/MacWorkflow";
import { RelatedMethods, ExperienceReport } from "./Experience";
import { useEffect, useState } from "react";
import { ThreadId, type EnvironmentId } from "@orbit/contracts";
import { Link } from "@tanstack/react-router";
import {
  needsDecision,
  running,
  type OperationSpec,
  type OperationDetail,
  type OperationPreview,
  type OperationItem,
  type OperationSummary,
} from "@orbit/shared/operation";
import { useProjects } from "../../state/entities";
import { Button } from "../../components/ui/button";
import type { Agent } from "../api/types";
import { Modal } from "../helpers/Modal";
import { operationRequest, refreshOperations, useOperations } from "./operationFeed";
import { OperationProgress, span } from "./OperationProgress";

const input =
  "mt-1 block w-full rounded-md border border-border bg-background/60 px-2 py-1.5 text-sm text-foreground";
const action = "text-xs font-medium text-[var(--orbit-live)] hover:underline disabled:opacity-50";
const defaults = { concurrency: 2, retries: 1, minutes: 0, tokens: 0, dollars: 0, perMillion: 0 };
type Limits = typeof defaults;
type Seed = { project: string; text: string };
type Props = { agents: readonly Agent[]; environment: EnvironmentId };
const notice = (e: unknown) => (e instanceof Error ? e.message : "Could not update the operation.");
const keys = Object.keys(defaults) as (keyof Limits)[];
const limitLabels: Record<keyof Limits, string> = {
  concurrency: "Parallel slots (1–4)",
  retries: "Retries per stage (0–5)",
  minutes: "Elapsed minutes",
  tokens: "Metered tokens",
  dollars: "Estimated USD",
  perMillion: "USD per million tokens",
};
function LimitsForm({ value, onChange }: { value: Limits; onChange: (v: Limits) => void }) {
  return (
    <div className="space-y-2 text-xs">
      <div className="grid grid-cols-2 gap-2">
        {keys.map((k) => (
          <label key={k}>
            {limitLabels[k]}
            <input
              type="number"
              min={k === "concurrency" ? 1 : 0}
              max={k === "concurrency" ? 4 : k === "retries" ? 5 : undefined}
              step={k === "dollars" || k === "perMillion" ? "any" : 1}
              value={value[k]}
              className={input}
              onChange={(e) => onChange({ ...value, [k]: Number(e.target.value) })}
            />
          </label>
        ))}
      </div>
      <p className="text-muted-foreground">
        Zero disables a time, token or cost limit. Cost uses your blended rate. Checks run between
        assignments. In-flight work can exceed a limit. Missing usage holds a metered budget.
      </p>
    </div>
  );
}
function Setup({
  agents,
  environment,
  seed,
  started,
}: { seed: Seed; started: (id: string) => void } & Props) {
  const projects = useProjects().filter((p) => p.environmentId === environment);
  const [spec, setSpec] = useState<OperationSpec>({
    ...defaults,
    project: seed.project || (projects.length === 1 ? projects[0]!.id : ""),
    name: seed.text.split("\n")[0]!.slice(0, 80),
    instruction: seed.text,
    items: [],
    folder: "",
    output: "",
    workers: [],
    reviewer: "",
    criteria: "Check each result against the instructions and identify exceptions.",
  });
  const [original, restore] = useState<OperationSpec | null>(null);
  const [folders, setFolders] = useState(false);
  const [lines, setLines] = useState("");
  const [preview, setPreview] = useState<OperationPreview | null>(null);
  const [issue, setIssue] = useState("");
  const [busy, setBusy] = useState(false);
  const plan = {
    ...spec,
    items: folders
      ? []
      : lines
          .split(/\r?\n/)
          .map((x) => x.trim())
          .filter(Boolean),
    folder: folders ? spec.folder.trim() : "",
    output: spec.output.trim(),
  };
  const edit = (changes: Partial<OperationSpec>) => {
    setIssue("");
    setSpec({ ...spec, ...changes });
  };
  const available = agents.filter((a) => a.status === "working" || a.status === "idle");
  const reader = (a: Agent) => !a.folderGrants.length && !a.browser;
  const selected = available.filter((a) => spec.workers.includes(a.id));
  const ready =
    projects.some((p) => p.id === plan.project) &&
    plan.instruction.length <= 8000 &&
    plan.instruction.trim() &&
    plan.name.trim() &&
    plan.criteria.trim() &&
    (!spec.experience || spec.reviewer) &&
    selected.length &&
    selected.length === plan.workers.length &&
    (folders ? plan.folder : plan.items.length);
  async function send(reuse = false) {
    if (busy || !ready) return;
    setBusy(true);
    setIssue("");
    if (preview) {
      const result = await operationRequest<{ id: string }>({
        action: reuse ? "reuse" : "start",
        ...(reuse ? { id: preview.duplicate?.id } : {}),
        spec: plan,
        key: preview.key,
      });
      if (!result?.id) throw new Error("Operation unavailable. Refresh the batch list.");
      started(result.id);
      void refreshOperations();
    } else {
      setPreview(await operationRequest<OperationPreview>({ action: "preview", spec: plan }));
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className="space-y-4 text-sm">
      {preview ? (
        <div className="space-y-3">
          <h3 className="font-medium">
            {spec.name} · {preview.items.length} items
          </h3>
          <p className="break-all text-xs text-muted-foreground">{preview.root}</p>
          {preview.impact && <details open={!!preview.impact.writers.length} className="text-xs">
            <summary className="cursor-pointer font-medium">Change impact{preview.impact.writers.length?" · Active writers":""}</summary>
            <ImpactReport report={preview.impact}/>
          </details>}
          {preview.duplicate && (
            <p role="status">
              Already independently verified in “{preview.duplicate.name}”. Check for changed inputs
              before repeating this work.{" "}
              <button
                className={action}
                onClick={() =>
                  void send(true).catch((e) => {
                    setIssue(notice(e));
                    setBusy(false);
                  })
                }
              >
                Use previous report without rerunning
              </button>
            </p>
          )}
          {preview.conflict && (
            <p>Other shared methods with this name differ. Confirm the rules below.</p>
          )}
          {spec.experience && preview.items.length > 1 && (
            <p>
              Only the first item will run. Inspect its independent review before releasing the
              rest.
            </p>
          )}
          <p className="whitespace-pre-wrap break-words">{spec.instruction}</p>
          <p>{spec.criteria}</p>
          <p className="text-xs">
            Workers · {selected.map((a) => a.name).join(", ")}
            <br />
            Reviewer · {agents.find((a) => a.id === spec.reviewer)?.name ?? "None"}
            <br />
            {spec.output
              ? "Serial writes"
              : "Read only · up to " + spec.concurrency + " in parallel"}{" "}
            · {spec.retries} retries per stage
          </p>
          <p className="text-xs text-muted-foreground">
            Limits ·{" "}
            {[
              spec.minutes && spec.minutes + " min",
              spec.tokens && spec.tokens + " tokens",
              spec.dollars && "$" + spec.dollars + " estimated",
            ]
              .filter(Boolean)
              .join(" · ") || "No time or usage limit"}
          </p>
          <ol className="max-h-56 list-decimal space-y-1 overflow-auto rounded-lg border border-border p-3 pl-8 text-xs">
            {preview.items.map((item, i) => (
              <li key={item} className="break-all">
                {item}
                {preview.outputs[i] ? " → " + preview.outputs[i] : ""}
              </li>
            ))}
          </ol>
          <p>
            Starting now uses real provider tokens and project access.
            {spec.output ? " The listed files may be created or modified." : ""}
          </p>
          <button
            className={action}
            onClick={() => {
              setPreview(null);
              setIssue("");
            }}
          >
            Edit batch
          </button>
        </div>
      ) : (
        <>
          <label className="block">
            Project
            <select
              className={input}
              value={spec.project}
              disabled={!!original}
              onChange={(e) => edit({ project: e.target.value })}
            >
              <option value="">Choose project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </label>
          {original ? (
            <div className="space-y-1 text-xs">
              <p>
                Adapted for this project. Review instructions and choose a separate reviewer. A
                verified sample is required before continuing.
              </p>
              <button
                className={action}
                onClick={() => {
                  setSpec(original);
                  restore(null);
                  setIssue("");
                }}
              >
                Restore original draft
              </button>
            </div>
          ) : (
            spec.project && (
              <RelatedMethods
                key={spec.project}
                project={spec.project}
                environment={environment}
                query={spec.name + " " + spec.instruction}
                agents={agents}
                apply={(m) => {
                  const safe = available.filter(reader).map((a) => a.id);
                  restore(spec);
                  edit({
                    experience: { id: m.id, version: m.version },
                    name: m.name,
                    instruction: [m.instruction, m.context].filter(Boolean).join("\n\n"),
                    criteria: m.criteria,
                    output: "",
                    workers: m.workers.filter((id) => safe.includes(id)),
                    reviewer: safe.includes(m.reviewer) ? m.reviewer : "",
                  });
                }}
              />
            )
          )}
          <label className="block">
            Operation name
            <input
              className={input}
              maxLength={100}
              value={spec.name}
              onChange={(e) => edit({ name: e.target.value })}
            />
          </label>
          <label className="block">
            Instructions for each item
            <textarea
              className={input}
              rows={3}
              maxLength={8000}
              value={spec.instruction}
              onChange={(e) => edit({ instruction: e.target.value })}
              placeholder="Check each folder for missing glossary entries."
            />
          </label>
          <label className="block">
            Acceptance criteria
            <textarea
              className={input}
              rows={2}
              maxLength={3000}
              value={spec.criteria}
              onChange={(e) => edit({ criteria: e.target.value })}
            />
          </label>
          <label className="block">
            Items
            <select
              className={input}
              value={folders ? "folder" : "lines"}
              onChange={(e) => setFolders(e.target.value === "folder")}
            >
              <option value="lines">One item per line</option>
              <option value="folder">Discover subfolders</option>
            </select>
          </label>
          {folders ? (
            <label className="block">
              Parent folder relative to project
              <input
                className={input}
                placeholder="Glossaries or . for project root"
                value={spec.folder}
                onChange={(e) => edit({ folder: e.target.value })}
              />
            </label>
          ) : (
            <textarea
              aria-label="Batch items"
              className={input}
              rows={4}
              value={lines}
              onChange={(e) => setLines(e.target.value)}
              placeholder={"Glossary/01\nGlossary/02"}
            />
          )}
          <p className="text-xs text-muted-foreground">
            Up to 2,000 items. Discovery includes immediate, non-hidden subfolders and skips links
            and node_modules.
          </p>
          <label className="block">
            Output file per item (optional)
            <input
              className={input}
              placeholder="{item}/report.md"
              value={spec.output}
              onChange={(e) => edit({ output: e.target.value })}
            />
          </label>
          <p className="text-xs text-muted-foreground">
            Leave blank for read-only work. Use {"{item}"} in a relative file path for serial edits.
            Orbit checks the recorded changes. Choose trusted workers and review permissions.
          </p>
          <fieldset>
            <legend>Workers</legend>
            <div className="mt-2 max-h-36 space-y-1 overflow-auto rounded-lg border border-border p-2">
              {available.map((a) => (
                <label key={a.id} className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    disabled={
                      (!plan.output && !reader(a) && !spec.workers.includes(a.id)) ||
                      a.id === spec.reviewer
                    }
                    checked={spec.workers.includes(a.id)}
                    onChange={(e) =>
                      edit({
                        workers: e.target.checked
                          ? [...spec.workers, a.id]
                          : spec.workers.filter((id) => id !== a.id),
                      })
                    }
                  />
                  {a.name} · {a.role}
                  {!reader(a) ? " · additional access" : ""}
                </label>
              ))}
              {!available.length && <p>No available agents.</p>}
            </div>
          </fieldset>
          <label className="block">
            Independent reviewer
            <select
              className={input}
              value={spec.reviewer}
              onChange={(e) => edit({ reviewer: e.target.value })}
            >
              <option value="">Worker checks only</option>
              {available
                .filter((a) => reader(a) && !spec.workers.includes(a.id))
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </select>
          </label>
          <p className="text-xs text-muted-foreground">
            Reviewers and read-only workers need browser access off and no additional folder grants.
          </p>
          <LimitsForm value={spec} onChange={edit} />
        </>
      )}
      {issue && <p role="alert">{issue}</p>}
      <Button
        size="orbit"
        disabled={busy || !ready}
        onClick={() =>
          void send().catch((e) => {
            setIssue(notice(e));
            setBusy(false);
          })
        }
      >
        {busy
          ? "Checking…"
          : preview
            ? spec.experience && preview.items.length > 1
              ? "Start sample"
              : "Start operation"
            : "Preview batch"}
      </Button>
    </fieldset>
  );
}
function exportReport(detail: OperationDetail) {
  const { summary: s, items, spec } = detail;
  const lines = [
    s.name,
    spec.instruction,
    spec.criteria,
    s.state +
      " · " +
      s.done +
      "/" +
      s.total +
      " complete · " +
      s.verified +
      " verified · " +
      s.blocked +
      " blocked · " +
      s.stopped +
      " skipped",
    span(s.elapsed) +
      " elapsed · " +
      s.agents +
      " agents · " +
      s.recovered +
      " recovered · " +
      s.retries +
      " retries",
    s.tokens +
      " metered tokens · " +
      s.unknown +
      " unmetered attempts" +
      (s.cost !== null ? " · estimated USD " + s.cost.toFixed(3) : ""),
    s.recommendation,
  ];
  for (const item of items)
    lines.push(
      "",
      item.index + 1 + ". " + item.item + " · " + item.phase,
      item.output,
      item.answer,
      item.proof,
      item.note,
      ...item.attempts.map((a) =>
        [a.name, a.model, a.review ? "Review" : "Work", a.thread, a.note]
          .filter(Boolean)
          .join(" · "),
      ),
    );
  const url = URL.createObjectURL(
    new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "Orbit-operation-" + s.id + ".txt";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
type Control = { action: string; index?: number; acceptChange?: boolean; limits?: Limits };
function ItemRow({
  item,
  environment,
  control,
}: {
  item: OperationItem;
  environment: EnvironmentId;
  control: (input: Control) => void;
}) {
  const [accept, setAccept] = useState(false);
  return (
    <details className="rounded-lg border border-border p-2 text-xs">
      <summary className="cursor-pointer break-words">
        {item.index + 1}. {item.item} · {item.phase}
        {item.attention ? " · Needs you" : ""}
      </summary>
      <div className="mt-2 space-y-2 break-words">
        {item.output && <p>Output · {item.output}</p>}
        {item.attempts.map((a) => (
          <p key={a.id}>
            {a.review ? "Review" : "Work"} · {a.name} {a.model}{" "}
            {a.thread && (
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId: environment, threadId: ThreadId.make(a.thread) }}
                className="underline"
              >
                Open chat
              </Link>
            )}
            {a.note && " · " + a.note}
          </p>
        ))}
        {item.answer && <p className="whitespace-pre-wrap">{item.answer}</p>}
        {item.proof && <p className={item.phase==="done"?"text-[var(--orbit-live)]":"text-muted-foreground"}>{item.phase==="done"?"":"Previous review · "}{item.proof}</p>}
        {item.note && <p>{item.note}</p>}
        {item.phase === "blocked" && (
          <>
            <label className="block">
              <input
                type="checkbox"
                checked={accept}
                onChange={(e) => setAccept(e.target.checked)}
              />{" "}
              I checked the last attempt
              {item.pending !== undefined ? " and accept the current file as the new baseline" : ""}
              .
            </label>
            <div className="flex gap-4">
              <button
                className={action}
                disabled={!accept}
                onClick={() =>
                  control({ action: "retry", index: item.index, acceptChange: accept })
                }
              >
                Retry this item
              </button>
              <button
                className={action}
                disabled={!accept}
                onClick={() => control({ action: "dismiss", index: item.index })}
              >
                Skip this item
              </button>
            </div>
          </>
        )}
      </div>
    </details>
  );
}
export function Run({
  id,
  environment,
  row,
  now,
}: {
  id: string;
  environment: EnvironmentId;
  row: OperationSummary | undefined;
  now: number;
}) {
  const [data, setData] = useState<OperationDetail | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, reload] = useState(0);
  const [limits, setLimits] = useState<Limits | null>(null);
  const [stop, setStop] = useState(false);
  const [filter, setFilter] = useState("All");
  const [count, setCount] = useState(40);
  useEffect(() => {
    const controller = new AbortController();
    void operationRequest<OperationDetail>({ action: "detail", id }, controller.signal)
      .then((d) => {
        if (controller.signal.aborted) return;
        if (!d?.summary || !d.spec || !Array.isArray(d.items))
          throw new Error("Incomplete operation report. Refresh the batch list.");
        setData(d);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(notice(e));
      });
    return () => controller.abort();
  }, [id, revision, row?.revision]);
  if (!data) return <p role="status">{error || "Loading operation…"}</p>;
  const s = data.summary;
  const control = (input: Control) => {
    if (busy) return;
    setBusy(true);
    setError("");
    void operationRequest({ ...input, id, revision: s.revision })
      .then(() => {
        setStop(false);
        setLimits(null);
      })
      .catch((e) => setError(notice(e)))
      .then(() => {
        setBusy(false);
        reload((v) => v + 1);
        void refreshOperations();
      });
  };
  const matches = data.items.filter(
    (i) =>
      filter === "All" ||
      (filter === "Needs you" && needsDecision(i)) ||
      (filter === "Active" && running(i)) ||
      (filter === "Done" && i.phase === "done") ||
      (filter === "Queued" && ["queued", "review"].includes(i.phase)),
  );
  return (
    <fieldset disabled={busy} className="space-y-4">
      <OperationProgress row={s} now={now || s.started + s.elapsed} />
      <p className="text-xs text-muted-foreground">
        {s.end
          ? "Finished " + new Date(s.end).toLocaleString()
          : "Last checked " + new Date(now || s.started + s.elapsed).toLocaleTimeString()}
      </p>
      {row?.attention && !s.attention && <p className="text-xs">{row.recommendation}</p>}
      {data.reusedAt && (
        <p className="text-xs text-muted-foreground">
          Reused {new Date(data.reusedAt).toLocaleDateString()} · One repeat of {s.total} items
          avoided. Original run used {span(s.elapsed)}
          {s.unknown ? "" : " and " + s.tokens.toLocaleString() + " tokens"}.
        </p>
      )}
      {!!s.end&&data.spec.output&&s.state!=="Stopped"&&data.items.some(i=>i.phase==="done"||i.note.startsWith("Output audit · "))&&<div className="text-xs text-muted-foreground">
        <button type="button" className={action} disabled={busy} onClick={()=>control({action:"auditOutputs"})}>Recheck outputs</button>
        {s.checkedOutputsAt?" · Last checked "+new Date(s.checkedOutputsAt).toLocaleString():""} · Flag changed files for review without rerunning work.
      </div>}
      <ProjectMacWorkflow operation={data.spec.output && s.done ? {id:s.id,revision:s.revision}:undefined} project={s.project} environment={environment} seed={s.name+" · "+s.state+" · "+s.done+"/"+s.total+" done · "+s.verified+" verified · "+s.blocked+" blocked"}/>
      <ExperienceReport
        data={data}
        environment={environment}
        expand={() => control({ action: "expand" })}
      />
      <details className="text-xs">
        <summary className="cursor-pointer">Instructions and criteria</summary>
        <p className="mt-2 whitespace-pre-wrap break-words">
          {data.spec.instruction + "\n" + data.spec.criteria}
        </p>
      </details>
      <div className="flex flex-wrap gap-3">
        {!s.end && s.state !== "Stopping" && (
          <>
            <button
              className={action}
              onClick={() => control({ action: s.paused ? "resume" : "pause" })}
            >
              {s.paused ? "Resume dispatch" : "Pause dispatch"}
            </button>
            <button
              className={action}
              onClick={() => setLimits(limits ? null : defaultsFrom(data.spec))}
            >
              {limits ? "Cancel edits" : "Review limits"}
            </button>
            <button className={action} onClick={() => setStop(!stop)}>
              Stop operation
            </button>
          </>
        )}
        <button className={action} onClick={() => exportReport(data)}>
          Save report
        </button>
      </div>
      {stop && (
        <div className="space-y-2 text-xs">
          <p>
            Skip remaining assignments? Started chats can still finish. Check them for outstanding
            actions.
          </p>
          <button className={action} onClick={() => control({ action: "stop" })}>
            Confirm stop
          </button>
        </div>
      )}
      {limits && (
        <div className="space-y-3">
          <LimitsForm value={limits} onChange={setLimits} />
          <Button size="orbit" onClick={() => control({ action: "limits", limits })}>
            Apply limits
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-xs">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        {["All", "Needs you", "Active", "Queued", "Done"].map((label) => (
          <button
            key={label}
            aria-pressed={label === filter}
            className={label === filter ? action : "text-xs text-muted-foreground"}
            onClick={() => {
              setFilter(label);
              setCount(40);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="space-y-2">
        {matches.slice(0, count).map((i) => (
          <ItemRow
            key={i.index + "-" + i.attempts.length}
            item={i}
            environment={environment}
            control={control}
          />
        ))}
        {!matches.length && (
          <p className="text-xs text-muted-foreground">No items in this group.</p>
        )}
        {matches.length > count && (
          <button className={action} onClick={() => setCount(count + 40)}>
            Show more items
          </button>
        )}
      </div>
    </fieldset>
  );
}
function defaultsFrom(spec: OperationSpec): Limits {
  const { concurrency, retries, minutes, tokens, dollars, perMillion } = spec;
  return { concurrency, retries, minutes, tokens, dollars, perMillion };
}
export function Operations({
  environment,
  agents,
  seed,
  initial,
  close,
}: Props & { seed: Seed | null; initial: string; close: () => void }) {
  const { rows, now, offline } = useOperations();
  const [page, setPage] = useState(initial || (seed ? "new" : "list"));
  return (
    <Modal
      variant="drawer"
      title={
        page === "new"
          ? "New batch operation"
          : page === "list"
            ? "Batch operations"
            : "Operation report"
      }
      onClose={close}
    >
      <div className="space-y-4 p-3">
        {offline && (
          <p role="alert" className="text-xs">
            Live updates unavailable. Check the Mac connection.
          </p>
        )}
        {page !== "list" && (
          <button className={action} onClick={() => setPage("list")}>
            All operations
          </button>
        )}
        {page === "list" ? (
          <>
            <Button size="orbit" onClick={() => setPage("new")}>
              New batch operation
            </Button>
            {!rows.length && (
              <p className="text-sm text-muted-foreground">
                Run the same instructions across a list of items or project folders. Preview the
                scope and choose the team before starting.
              </p>
            )}
            {rows.map((row) => (
              <button
                key={row.id}
                className="block w-full rounded-lg border border-border p-3 text-left hover:bg-muted/40"
                onClick={() => setPage(row.id)}
              >
                <OperationProgress row={row} now={now} />
              </button>
            ))}
          </>
        ) : page === "new" ? (
          <Setup
            environment={environment}
            agents={agents}
            seed={seed ?? { project: "", text: "" }}
            started={setPage}
          />
        ) : (
          <Run
            key={page}
            id={page}
            environment={environment}
            row={rows.find((r) => r.id === page)}
            now={now}
          />
        )}
      </div>
    </Modal>
  );
}
