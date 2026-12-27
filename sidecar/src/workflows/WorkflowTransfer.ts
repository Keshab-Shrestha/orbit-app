import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import {
  needsWorkflowApproval,
  requirementsForStep,
  pilotKey,
  type MethodResults,
  type PilotModel,
  type TransferReview,
  type WorkflowIdea,
} from "@orbit/shared/workflowPlan";
import { fingerprints } from "../goals/ProjectAudit.ts";
import { workspaceStamp } from "../goals/WorkspaceContinuity.ts";
import { methodRules, stageFor } from "./MethodRules.ts";
import {
  digest,
  eligible,
  memberKey,
  methodHistory,
  roster,
  workflowSignature,
  type DB,
} from "./OperationStore.ts";
import { workflowUsage } from "./WorkflowInsights.ts";

type Link = {
  id: string;
  source: string;
  workflow: string;
  origin: string;
  destination: string;
  issued: number;
  version: string;
  shape: string;
  withdrawn: number;
};
type Run = ReturnType<typeof methodHistory>["runs"][number];
type Source = { config: string; signature: string; baseline: string };
const decode = (s: Source) => ({
  config: JSON.parse(s.config) as {
    agents: string[];
    model: PilotModel | null;
    write: boolean;
    workspace: string;
  },
  idea: JSON.parse(s.baseline) as WorkflowIdea,
});
const period = 90 * 86400000;
const shapeOf = (steps: Run["steps"]) => digest(steps.map((s) => stageFor(s.prompt)[0]));
export const transferModel = Effect.fn("workflow.transfers.model")(function* (
  db: DB,
  project: string,
  id: string,
  models: readonly PilotModel[],
) {
  const [row] = yield* db<{
    model: string | null;
  }>`SELECT json_extract(p.config,'$.model.model') model FROM mac_workflow_transfers t
    JOIN mac_workflow_pilots p ON p.id=t.source AND p.project=t.origin WHERE t.id=${id} AND t.destination=${project} AND t.withdrawn=0`;
  return models.find((m) => m.model === row?.model)?.model;
});
const history = (project: string, since: number, workflow = "") =>
  Effect.try({
    try: () => methodHistory(project, since, workflow),
    catch: () => "Workflow history unavailable",
  });
const tokensFor = (skills: string) => skills.toLowerCase().match(/[a-z]{4,}/g) ?? [];
export const initTransfers = Effect.fn("workflow.transfers.init")(function* (db: DB) {
  yield* db`CREATE TABLE IF NOT EXISTS mac_workflow_transfers (
    id TEXT PRIMARY KEY,source TEXT NOT NULL,workflow TEXT NOT NULL,origin TEXT NOT NULL,
    destination TEXT NOT NULL,issued INTEGER NOT NULL,version TEXT NOT NULL,
    shape TEXT NOT NULL,withdrawn INTEGER NOT NULL DEFAULT 0)`;
  yield* db`CREATE UNIQUE INDEX IF NOT EXISTS mac_workflow_one_transfer ON mac_workflow_transfers(source,destination) WHERE withdrawn=0`;
});
const results = Effect.fn("workflow.transfers.results")(function* (
  db: DB,
  project: string,
  runs: Run[],
) {
  const good = runs.filter((r) => r.result === "ok");
  const tasks = good.flatMap((r) => r.tasks);
  const usage = yield* workflowUsage(db, project, tasks);
  const complete =
    good.length > 0 &&
    good.every((r) => r.tasks.length === r.steps.length) &&
    usage.length === tasks.length;
  const result: MethodResults = {
    runs: runs.length,
    passed: good.length,
    elapsed: good.length ? Math.round(good.reduce((n, r) => n + r.elapsed, 0) / good.length) : null,
    retries: complete ? usage.reduce((n, r) => n + r.retries, 0) : null,
    tokens:
      complete && usage.every((r) => r.tokens !== null)
        ? Math.round(usage.reduce((n, r) => n + (r.tokens ?? 0), 0) / good.length)
        : null,
  };
  return result;
});
const localRuns = Effect.fn("workflow.transfers.local")(function* (db: DB, link: Link) {
  const pilots = yield* db<{
    id: string;
    transfer: string | null;
  }>`SELECT id,json_extract(baseline,'$.transfer.id') transfer FROM mac_workflow_pilots WHERE project=${link.destination} AND accepted=1`;
  const ids = new Map(pilots.map((p) => [p.id, p.transfer]));
  const { runs } = yield* history(link.destination, link.issued - period);
  const key = (run: Run) => ids.get(pilotKey(run.steps[0]?.id ?? "") ?? "");
  return {
    before: runs
      .filter((r) => r.finished < link.issued && key(r) === null && shapeOf(r.steps) === link.shape)
      .slice(0, 20),
    after: runs.filter((r) => r.started >= link.issued && key(r) === link.id).slice(0, 20),
  };
});
const poor = (runs: Run[]) =>
  runs.length >= 3 && runs.slice(0, 3).every((r) => r.result === "failed");
const inspect = Effect.fn("workflow.transfers.inspect")(function* (
  db: DB,
  link: Link,
  now: number,
  models: readonly PilotModel[] = [],
  draft?: { steps: readonly { agentId: string; prompt: string }[]; write: boolean },
) {
  const fail = (issue: string): { issue: string; preview?: WorkflowIdea; shape?: string } => ({
    issue,
  });
  if (link.withdrawn) return fail("Withdrawn by owner.");
  if (now - link.issued >= period) return fail("Approval expired after 90 days.");
  if (link.origin === link.destination) return fail("Choose a different project.");
  const projects = yield* db<{
    project_id: string;
    workspace_root: string;
  }>`SELECT project_id,workspace_root FROM projection_projects WHERE project_id IN (${link.origin},${link.destination}) AND deleted_at IS NULL AND archived_at IS NULL`;
  const root = (p: string) => projects.find((r) => r.project_id === p)?.workspace_root;
  const from = root(link.origin),
    to = root(link.destination);
  const [source] =
    yield* db<Source>`SELECT config,signature,baseline FROM mac_workflow_pilots WHERE id=${link.source} AND project=${link.origin} AND accepted=1 AND passed=1`;
  if (!from || !to || !source)
    return fail("Both projects and the approved source must be available.");
  const { config, idea } = decode(source);
  if (idea.transfer) return fail("Only the original project can approve reuse.");
  const stamp = yield* Effect.promise(() => workspaceStamp(to));
  if (
    !stamp ||
    stamp === config.workspace ||
    (yield* Effect.promise(() => workspaceStamp(from))) !== config.workspace
  )
    return fail("Choose separate, available project folders.");
  const { steps, runs } = yield* history(link.origin, now - period, link.workflow);
  if (
    !steps.length ||
    steps.some((s, i) => s.id !== "pilot_" + link.source + "_" + i) ||
    workflowSignature(steps) !== source.signature
  )
    return fail("The source workflow changed. Review a new sample.");
  const matching = runs.filter(
    (r) => r.steps[0]?.id === steps[0]?.id && workflowSignature(r.steps) === source.signature,
  );
  const good = matching.filter((r) => r.result === "ok" && r.tasks.length === steps.length);
  const last = good[0]?.finished;
  if (!last || poor(matching))
    return fail("Run the approved source successfully to provide recent evidence.");
  for (const [i, step] of steps.entries()) {
    const names = requirementsForStep(step.prompt).files;
    if (!names.length) continue;
    const [proof] = yield* db<{
      finished: string | null;
    }>`SELECT finished FROM mac_workflow_proofs WHERE task=${good[0]!.tasks[i]!} AND workspace=${config.workspace}`;
    const current = yield* Effect.promise(() => fingerprints(from, names));
    if (!proof?.finished || current.includes("unknown") || current.join(",") !== proof.finished)
      return fail("The verified source outputs changed. Run the source again.");
  }
  const members = yield* Effect.try({ try: roster, catch: () => "Agent roster unavailable" });
  const originals = steps.map((s) => members.find((m) => m.id === s.agentId));
  if (originals.some((m, i) => !m || memberKey(m) !== config.agents[i]))
    return fail("Source permissions or skills changed. Review a fresh sample.");
  const sourceRules = yield* methodRules(db, link.origin, from);
  if (sourceRules.issue([], false, false)) return fail("Source project rules prevent sharing.");
  const rules = yield* methodRules(db, link.destination, to);
  const stages = steps.map((s) => stageFor(s.prompt));
  const approval = steps.some((s) => needsWorkflowApproval(s.prompt));
  const blocked =
    rules.issue(
      steps.map((s) => s.prompt),
      config.write,
      steps.length > 1,
      approval,
    ) ||
    (draft
      ? rules.issue(
          draft.steps.map((s) => s.prompt),
          draft.write,
          draft.steps.length > 1,
        )
      : "");
  if (
    draft &&
    ((!config.write && draft.write) ||
      draft.steps.length !== steps.length ||
      steps.some(
        (s, i) => needsWorkflowApproval(s.prompt) && !needsWorkflowApproval(draft.steps[i]!.prompt),
      ))
  )
    return fail("Keep the approved step count, permissions and required confirmations.");
  const shape = shapeOf(steps);
  const version = digest([
    link.origin,
    link.workflow,
    link.source,
    source.signature,
    link.destination,
    stamp,
    rules.version,
    shape,
  ]);
  if (link.version && link.version !== version)
    return fail(blocked || "Project rules or workspace changed. Withdraw and review again.");
  const candidates = members.filter((m) => eligible(m, false));
  if (draft) {
    for (const [i, s] of draft.steps.entries()) {
      if (!candidates.some((m) => m.id === s.agentId))
        return fail("Choose available local agents without browser access or extra folder grants.");
      if (
        draft.steps.some(
          (other, j) => other.agentId === s.agentId && steps[j]!.agentId !== steps[i]!.agentId,
        )
      )
        return fail("Keep independent roles assigned to different agents.");
    }
  }
  const selected = new Map<string, string>();
  let trained = false;
  const adapted = stages.map(([label, pattern, action, check], i) => {
    const original = originals[i]!;
    const score = (m: typeof original) => {
      const skills = new Set(tokensFor(m.skills));
      return (
        (pattern.test(m.soul + " " + m.skills) ? 5 : 0) +
        Math.min(4, tokensFor(original.skills).filter((k) => skills.has(k)).length) +
        (m.status === "idle" ? 1 : 0)
      );
    };
    const best = candidates
      .filter((m) => !Array.from(selected.values()).includes(m.id))
      .sort((a, b) => score(b) - score(a))[0];
    if (!selected.has(original.id) && best) selected.set(original.id, best.id);
    const agentId = selected.get(original.id) ?? "";
    const local = candidates.find((m) => m.id === agentId);
    if (local && label !== "Process" && pattern.test(local.skills)) trained = true;
    return {
      agentId,
      prompt:
        action +
        ": {item}\nOrbit check: " +
        check +
        (needsWorkflowApproval(steps[i]!.prompt) ? "\nOrbit approval: required" : ""),
    };
  });
  const model = models.find((m) => m.model === config.model?.model);
  const names = stages.map((s) => s[0]);
  const transfer = {
    id: link.id,
    origin: link.origin,
    stages: names,
    verified: good.length,
    last,
    expires: Math.min(last, link.issued) + period,
    writes: config.write,
    approval,
    trained,
    modelMatch: !!model,
  };
  const preview: WorkflowIdea = {
    id: link.id,
    version,
    project: link.destination,
    name: names.join(" → ").slice(0, 100),
    kind: idea.kind,
    count: good.length,
    rejected: matching.length - good.length,
    corrections: 0,
    elapsed: Math.round(good.reduce((n, r) => n + r.elapsed, 0) / good.length),
    review: null,
    tokens: null,
    models: model ? [model.model] : [],
    skills: [],
    recent: good.slice(0, 4).map((r) => r.finished),
    steps: adapted,
    dismissed: false,
    transfer,
  };
  return { preview, shape, issue: blocked };
});
export const transferGuard = Effect.fn("workflow.transfers.guard")(function* (
  db: DB,
  idea: WorkflowIdea,
  steps: readonly { agentId: string; prompt: string }[],
  write: boolean,
) {
  const [link] =
    yield* db<Link>`SELECT * FROM mac_workflow_transfers WHERE id=${idea.id} AND destination=${idea.project} AND version=${idea.version} AND withdrawn=0`;
  if (!link) return "This shared method was withdrawn or replaced.";
  const check = yield* inspect(db, link, yield* Clock.currentTimeMillis, [], { steps, write });
  if (check.issue) return check.issue;
  if (poor((yield* localRuns(db, link)).after))
    return "Reuse paused after three failures. Review the method again.";
  return "";
});

export const transferIdeas = Effect.fn("workflow.transfers.ideas")(function* (
  db: DB,
  project?: string,
  id?: string,
) {
  const now = yield* Clock.currentTimeMillis;
  const rows = yield* db<
    Link & { hidden: number }
  >`SELECT t.*,c.idea IS NOT NULL hidden FROM mac_workflow_transfers t
  LEFT JOIN mac_workflow_choices c ON t.destination=c.project AND c.idea=t.id
  WHERE t.withdrawn=0 AND t.issued>${now - period} AND (${project ?? ""}='' OR t.destination=${project ?? ""})
  AND (${id ?? ""}='' OR t.id=${id ?? ""}) ORDER BY issued DESC`;
  const ideas: WorkflowIdea[] = [];
  const lower: WorkflowIdea[] = [];
  for (const row of rows) {
    const { preview, issue } = yield* inspect(db, row, now);
    if (!preview || issue) continue;
    const { after } = yield* localRuns(db, row);
    if (poor(after)) continue;
    preview.dismissed = !!row.hidden;
    if (after.length && after.filter((r) => r.result === "ok").length * 2 < after.length)
      lower.push(preview);
    else ideas.push(preview);
  }
  return [...ideas, ...lower];
});

export const manageTransfers = Effect.fn("workflow.transfers.manage")(function* (
  db: DB,
  input: {
    action: string;
    project: string;
    prior: string;
    workflow: string;
    destination?: string;
    id?: string;
    version?: string;
    approved?: boolean;
  },
  models: readonly PilotModel[],
) {
  const { project: origin, prior: source, workflow, destination } = input;
  const now = yield* Clock.currentTimeMillis;
  if (input.action === "withdraw") {
    const rows =
      yield* db`UPDATE mac_workflow_transfers SET withdrawn=${now} WHERE id=${input.id ?? ""} AND origin=${origin} AND source=${source} AND withdrawn=0 RETURNING id`;
    return { issue: rows.length ? "" : "This approval is unavailable.", links: [] };
  }
  const review: TransferReview = { issue: "", links: [] };
  if (destination) {
    const link = {
      id: "reuse_" + digest([source, destination, now]).slice(0, 40),
      source,
      origin,
      workflow,
      destination,
      issued: now,
      withdrawn: 0,
      version: "",
      shape: "",
    };
    const { issue, preview, shape } = yield* inspect(db, link, now, models);
    review.issue = issue;
    if (preview) review.preview = preview;
    if (input.action === "share") {
      if (issue || !preview || !shape || input.version !== preview.version || !input.approved)
        return { issue: issue || "Refresh the destination review before sharing.", links: [] };
      const rows =
        yield* db`INSERT OR IGNORE INTO mac_workflow_transfers(id,source,workflow,origin,destination,issued,version,shape) VALUES(${link.id},${source},${workflow},${origin},${destination},${now},${preview.version},${shape}) RETURNING id`;
      return {
        issue: rows.length ? "" : "Withdraw the current approval before sharing again.",
        links: [],
      };
    }
  }
  const links =
    yield* db<Link>`SELECT * FROM mac_workflow_transfers WHERE origin=${origin} AND source=${source} ORDER BY issued DESC`;
  for (const link of links) {
    const { before, after } = yield* localRuns(db, link);
    const status =
      (yield* inspect(db, link, now)).issue ||
      (poor(after) ? "Paused after three failed runs." : "Active");
    review.links.push({
      id: link.id,
      destination: link.destination,
      issued: link.issued,
      withdrawn: !!link.withdrawn,
      status,
      before: yield* results(db, link.destination, before),
      after: yield* results(db, link.destination, after),
    });
  }
  return review;
});
