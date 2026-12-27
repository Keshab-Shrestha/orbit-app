// @effect-diagnostics nodeBuiltinImport:off -- Mac checkout identity, read-only roster and local directory discovery.
import { createHash, randomUUID } from "node:crypto";
import { realpath, opendir } from "node:fs/promises";
import { resolve, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import {
  operationSummary,
  type Operation,
  type OperationSpec,
  type OperationItem,
  type OperationSummary,
} from "@orbit/shared/operation";
import { requirementsForStep } from "@orbit/shared/workflowPlan";
import { workspaceStamp } from "../goals/WorkspaceContinuity.ts";
import { batchSources, projectMap } from "../goals/ProjectMap.ts";
import { fingerprints } from "../goals/ProjectAudit.ts";
import { home, workspaceHold } from "../background/MacResources.ts";

export type DB = SqlClient.SqlClient;
export type Member = {
  id: string;
  name: string;
  maxRuns: number;
  soul: string;
  version: number;
  folders: string;
  status: string;
  skills: string;
  browser: number;
};
export const memberKey = (a: Member) => digest([a.id, a.version, a.skills, a.folders, a.browser]);
const encode = (x: unknown) => JSON.stringify(x);
export const digest = (x: unknown) => createHash("sha256").update(encode(x)).digest("hex");
type FrozenStep = { id: string; agentId: string; prompt: string };
export const workflowSignature = (steps: readonly Pick<FrozenStep, "agentId" | "prompt">[]) =>
  digest(steps.map((s) => [s.agentId, s.prompt.trim()]));

export function methodHistory(project: string, since: number, workflow = "") {
  const db = new DatabaseSync(join(home, "orbit.sqlite"), { readOnly: true });
  try {
    const steps = workflow ? db.prepare(
      `SELECT s.step_id id,s.agent_id agentId,s.prompt FROM workflow_steps s
       JOIN workflows w ON w.id=s.workflow_id WHERE w.project_id=? AND w.id=? ORDER BY s.position`
    ).all(project, workflow) as FrozenStep[] : [];
    const rows = db.prepare(
      `SELECT e.steps,e.started_at started,e.finished_at finished,a.result,a.duration_ms elapsed,
       (SELECT json_group_array(task_id) FROM (SELECT task_id FROM workflow_execution_tasks t WHERE t.execution_id=e.id ORDER BY t.step)) tasks
       FROM workflow_executions e JOIN automation_runs a ON a.id=e.id
       WHERE e.project_id=? AND e.finished_at>=? AND (?='' OR e.workflow_id=?)
       AND a.result IN ('ok','failed') AND json_array_length(e.cancelled_steps)=0
       AND json_extract(e.steps,'$[0].id') LIKE 'pilot_%'
       ORDER BY e.finished_at DESC LIMIT 100`
    ).all(project, since, workflow, workflow) as {
      steps: string; started: number; finished: number; result: string; elapsed: number; tasks: string;
    }[];
    return { steps, runs: rows.map(r => ({
      ...r, steps: JSON.parse(r.steps) as FrozenStep[], tasks: JSON.parse(r.tasks) as string[],
    })) };
  } finally {
    db.close();
  }
}
export function roster() {
  const db = new DatabaseSync(join(home, "orbit.sqlite"), { readOnly: true });
  try {
    return db
      .prepare(
        `SELECT a.id,a.name,a.max_runs AS maxRuns,a.folder_grants AS folders,a.skill_ids AS skills,a.browser,a.status,s.version,s.body AS soul FROM agents a JOIN agent_souls s ON a.id=s.agent_id WHERE s.version=(SELECT max(version) FROM agent_souls WHERE agent_id=a.id)`,
      )
      .all() as Member[];
  } finally {
    db.close();
  }
}
export function eligible(a: Member, write: boolean) {
  return (
    (a.status === "idle" || a.status === "working") &&
    a.maxRuns > 0 &&
    (write || (a.folders === "[]" && !a.browser))
  );
}
const safe = (s: string) =>
  !!s && s === s.trim() && !/[\r\n]/.test(s) && !requirementsForStep("Orbit output: " + s).invalid;
export async function directories(root: string, folder: string) {
  const base = await realpath(root);
  if (folder !== "." && !safe(folder)) throw new Error("Enter a project-relative directory.");
  const dir = resolve(base, folder);
  if ((await realpath(dir)).normalize("NFC") !== dir.normalize("NFC"))
    throw new Error("Choose a real directory inside this checkout.");
  const result: string[] = [];
  for await (const entry of await opendir(dir)) {
    if (entry.name.startsWith(".") || !entry.isDirectory() || entry.name === "node_modules")
      continue;
    const name = relative(base, join(dir, entry.name));
    if (!safe(name)) throw new Error("Unsafe directory name in selection.");
    result.push(name);
    if (result.length > 2000) throw new Error("Choose a smaller directory (up to 2,000 items).");
  }
  return result.sort();
}
export function validLimits(
  s: Pick<
    OperationSpec,
    "minutes" | "tokens" | "dollars" | "perMillion" | "concurrency" | "retries"
  >,
) {
  return (
    [s.minutes, s.tokens, s.concurrency, s.retries].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) &&
    s.minutes <= 525600 &&
    s.tokens <= 1e12 &&
    s.concurrency >= 1 &&
    s.concurrency <= 4 &&
    s.retries <= 5 &&
    [s.dollars, s.perMillion].every((n) => Number.isFinite(n) && n >= 0 && n <= 1e7) &&
    (!s.dollars || !!s.perMillion)
  );
}
export async function prepareOperation(
  root: string,
  spec: OperationSpec,
  now: number,
  members: Member[],
) {
  const fail = (message: string): never => {
    throw new Error(message);
  };
  if (!spec.name.trim() || !spec.instruction.trim() || !spec.criteria.trim() || !validLimits(spec))
    fail("Check the instructions, acceptance criteria and limits.");
  if (
    !spec.workers.length ||
    new Set(spec.workers).size !== spec.workers.length ||
    spec.workers.includes(spec.reviewer)
  )
    fail("Select workers and a separate reviewer.");
  const agents: Record<string, string> = {};
  for (const id of [...spec.workers, spec.reviewer].filter(Boolean)) {
    const a = members.find((m) => m.id === id);
    if (!a || !eligible(a, !!spec.output && id !== spec.reviewer))
      throw new Error(
        "Choose available agents. Read-only agents must have no browser or additional folder access.",
      );
    agents[id] = memberKey(a);
  }
  if (spec.output && !spec.output.includes("{item}")) fail("Include {item} in the output path.");
  const hold = await workspaceHold(root, !!spec.output);
  if (hold) fail(hold);
  const stamp = await workspaceStamp(root);
  if (!stamp) throw new Error("Project folder unavailable.");
  const names = spec.folder ? await directories(root, spec.folder) : [...spec.items];
  if (
    !names.length ||
    names.length > 2000 ||
    names.some((n) => !n.trim() || n.length > 400 || /[\r\n\0]/.test(n))
  )
    fail("Choose 1–2,000 items of up to 400 characters each.");
  const unique = (entries: string[]) =>
    new Set(entries.map((v) => v.normalize("NFC").trim().toLowerCase())).size === entries.length;
  if (!unique(names)) fail("Remove duplicate items before starting.");
  const outputs = names.map((n) => spec.output.replaceAll("{item}", () => n));
  if (spec.output && (!unique(outputs) || outputs.some((n) => !safe(n))))
    fail("Each output must be a unique project-relative file.");
  const baseline = spec.output ? await fingerprints(root, outputs) : [];
  if (baseline.includes("unknown") || stamp !== (await workspaceStamp(root)))
    fail(
      "The checkout changed or an output is unsafe, inaccessible or exceeds the file checkpoint limits.",
    );
  const map=spec.output?await projectMap(root):undefined;
  if(map&&map.stamp!==stamp)fail(map.unavailable??"Checkout changed while mapping.");
  const proofs=map?names.map((item,i)=>batchSources(map,spec,item,outputs[i]!)):[];
  const key = digest([spec, names, stamp, baseline, agents, proofs]);
  const items: OperationItem[] = names.map((item, index) => ({
    index,
    item,
    output: outputs[index]!,
    ...(proofs[index]?{sources:proofs[index]}:{}),
    phase: "queued",
    attempts: [],
    next: 0,
    note: "",
    answer: "",
    proof: "",
    baseline: baseline[index] ?? "",
  }));
  const op: Operation = {
    id: randomUUID(),
    spec,
    root,
    stamp,
    agents,
    started: now,
    revision: 1,
    paused: false,
    stopped: false,
    hold: "",
    items,
  };
  return { op, map, preview: { key, items: names, outputs: spec.output ? outputs : [], root } };
}

export const initOperations = Effect.fn("operations.init")(function* (db: DB) {
  yield* db`CREATE TABLE IF NOT EXISTS mac_operations(
 id TEXT PRIMARY KEY, project TEXT NOT NULL, started INTEGER NOT NULL, revision INTEGER NOT NULL, active INTEGER NOT NULL,
 summary TEXT NOT NULL, payload TEXT NOT NULL)`;
  yield* db`CREATE UNIQUE INDEX IF NOT EXISTS mac_operations_active ON mac_operations(project) WHERE active=1`;
  yield* db`CREATE TABLE IF NOT EXISTS mac_experience(
 id TEXT PRIMARY KEY, source TEXT NOT NULL, destination TEXT NOT NULL, payload TEXT NOT NULL,
 checked INTEGER NOT NULL, reason TEXT NOT NULL DEFAULT '', UNIQUE(source,destination))`;
  yield* db`CREATE TABLE IF NOT EXISTS mac_reused_reports(source TEXT PRIMARY KEY, reused INTEGER NOT NULL)`;
  yield* db`CREATE INDEX IF NOT EXISTS mac_experience_due ON mac_experience(reason,checked)`;
});
const decode = (s: string): Operation => JSON.parse(s);
export const readOperation = Effect.fn("operations.read")(function* (db: DB, id: string) {
  const [row] = yield* db<{ payload: string }>`SELECT payload FROM mac_operations WHERE id=${id}`;
  return row ? decode(row.payload) : null;
});
export const insertOperation = Effect.fn("operations.insert")(function* (db: DB, op: Operation) {
  const summary = operationSummary(op, op.started);
  const inserted =
    yield* db`INSERT OR IGNORE INTO mac_operations VALUES(${op.id},${op.spec.project},${op.started},1,1,${encode(summary)},${encode(op)}) RETURNING id`;
  return inserted.length > 0;
});
export const saveOperation = Effect.fn("operations.save")(function* (
  db: DB,
  op: Operation,
  now: number,
) {
  const next = { ...op, revision: op.revision + 1 };
  const summary = operationSummary(next, now);
  const updated =
    yield* db`UPDATE OR IGNORE mac_operations SET payload=${encode(next)},summary=${encode(summary)},active=${summary.end ? 0 : 1},revision=${next.revision}
  WHERE id=${op.id} AND revision=${op.revision} RETURNING id`;
  if (!updated.length) return false;
  op.revision = next.revision;
  return true;
});
const parseSummary = (s: string): OperationSummary => JSON.parse(s);
export const listOperations = Effect.fn("operations.list")(function* (db: DB) {
  const rows = yield* db<{
    summary: string;
  }>`SELECT summary FROM mac_operations m JOIN projection_projects p ON p.project_id=m.project
  WHERE p.deleted_at IS NULL AND p.archived_at IS NULL ORDER BY m.active DESC,json_extract(summary,'$.attention') DESC,m.started DESC`;
  const results = rows.map((r) => parseSummary(r.summary));
  const stale = yield* db<{
    source: string;
    id: string;
  }>`SELECT source,id FROM mac_experience WHERE reason<>''`;
  const finished = new Set(results.filter((r) => r.end && r.done).map((r) => r.experience?.id));
  const review = new Set(stale.filter((r) => finished.has(r.id)).map((r) => r.source));
  for (const row of results)
    if (review.has(row.id)) {
      row.attention = true;
      row.recommendation =
        "Shared evidence changed. Review the affected projects or withdraw sharing.";
    }
  return results;
});
