import { failureArea, verifiedBuild } from "./BuildEvidence.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { clean, day, digest } from "./Signals.ts";

export type DB = SqlClient.SqlClient;
export type Signal = {
  trusted?: boolean;
  area?: ReturnType<typeof failureArea> | undefined;
  project: string;
  match: string;
  key: string;
  stamp: string;
  at: number;
  origin: "watch" | "webhook" | "schedule";
  status: "failed" | "passed" | "pending";
  thread: string | null;
  task: string | null;
  runAt?: string;
  pr?: number;
  revision?: string;
  checks?: number;
  label?: string;
};
export type Incident = {
  key: string;
  project: string;
  match: string;
  signals: Signal[];
  status: Signal["status"];
  at: number;
};
export type Scope = {
  project: string;
  identity: string;
  revision: number;
  mode: string;
  approved: number;
  expires: number;
};

const fingerprint = (project: string, host: string, repo: string, sha: string) => {
  if (
    !/^[a-z0-9.-]+(?::[0-9]{1,5})?$/iu.test(host) ||
    !/^[\w.-]+(?:\/[\w.-]+)+$/u.test(repo) ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(sha)
  )
    return;
  const match = digest(["build", host.toLowerCase(), repo.toLowerCase(), sha.toLowerCase()]);
  return { match, key: digest([project, match]), revision: sha.toLowerCase().slice(0, 10) };
};
function normalizeUrl(value: string, repo: string) {
  try {
    const url = new URL(value);
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      url.pathname.replace(/\/$/u, "").toLowerCase() === "/" + repo.toLowerCase()
    )
      return url.host;
  } catch {
    return;
  }
}
const encode = (values: string[]) => JSON.stringify(values);
const date = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const fresh = (at: number, now: number) =>
  Number.isFinite(at) && at > now - 3 * day && at <= now + 60000;

export const signals = Effect.fn("personal.signals")(function* (
  db: DB,
  scopes: Scope[],
  hidden: string[],
  now: number,
) {
  const result: Signal[] = [];
  if (!scopes.length) return result;
  const projects = encode(scopes.map((s) => s.project));
  const [exclusions] =
    yield* db`SELECT 1 FROM sqlite_master WHERE name='mac_continuity_exclusions'`;
  const excluded = exclusions
    ? db.literal(
        "AND NOT EXISTS(SELECT 1 FROM mac_continuity_exclusions x WHERE x.thread=t.thread_id AND x.project=t.project_id)",
      )
    : db.literal("");
  const visible = db`t.deleted_at IS NULL AND t.archived_at IS NULL
    AND json_extract(t.payload_json,'$.guestShare') IS NULL
    AND json_extract(t.payload_json,'$.delegatedFrom') IS NULL
    AND json_extract(t.payload_json,'$.lineage.relationshipToParent') IS NULL
    AND json_extract(t.payload_json,'$.historyOrigin') IS NULL
    AND json_extract(t.payload_json,'$.lineage.sideChat') IS NOT 1
    AND t.thread_id NOT IN (SELECT value FROM json_each(${encode(hidden)}))
    ${excluded}`;
  const watches = yield* db<{
    project: string;
    thread: string;
    updated: string;
    host: string;
    repo: string;
    sha: string;
    pr: number;
    failed: number;
    passed: number;
    started: string;
  }>`
    SELECT t.project_id project,t.thread_id thread,t.updated_at updated,json_extract(l.value,'$.host') host,
      json_extract(l.value,'$.repository') repo,json_extract(l.value,'$.number') pr,
      json_extract(l.value,'$.watch.headSha') sha,json_extract(l.value,'$.watch.startedAt') started,
      json_array_length(l.value,'$.watch.failedChecks') failed,json_extract(l.value,'$.watch.passed') passed
    FROM orchestration_v2_projection_threads t,json_each(t.payload_json,'$.pullRequests') l
    WHERE t.project_id IN (SELECT value FROM json_each(${projects})) AND ${visible}
      AND json_extract(l.value,'$.source')<>'stack-dismissed' AND json_type(l.value,'$.watch')='object'
      AND json_extract(l.value,'$.watch.awaitingBaseline') IS NULL
      AND coalesce(json_extract(l.value,'$.snapshot.state'),'open') NOT IN ('closed','merged')
      AND t.updated_at>=${date(now - 3 * day)} ORDER BY t.updated_at DESC LIMIT 500`;
  for (const row of watches) {
    const ids = fingerprint(row.project, row.host, row.repo, row.sha);
    const at = Date.parse(row.updated);
    if (!ids || !fresh(at, now) || !Number.isSafeInteger(row.pr) || row.pr < 1) continue;
    const proof = verifiedBuild(row, now);
    result.push({
      ...ids,
      origin: "watch",
      at,
      project: row.project,
      pr: row.pr,
      thread: row.thread,
      task: null,
      trusted: !!proof,
      area: proof?.area,
      checks: row.failed,
      status: row.failed ? "failed" : row.passed ? "passed" : "pending",
      stamp: digest(["pr", row.thread, row.pr, row.started, row.sha]),
    });
  }
  const active = db`s.enabled=1 AND s.project_id IN (SELECT value FROM json_each(${projects}))
    AND (s.thread_id IS NULL OR (t.project_id=s.project_id AND ${visible}))`;
  const webhooks = yield* db<{
    project: string;
    thread: string | null;
    task: string;
    id: string;
    received: string;
    repo: string;
    url: string;
    sha: string;
    state: string;
    job: string | null;
    stamp: string | null;
    age: number | null;
  }>`
    WITH authorized AS (
      SELECT s.project_id project,s.thread_id thread,s.task_id task,d.delivery_id id,d.received_at received,
        json_extract(s.schedule_json,'$.maxDeliveryAgeMinutes') age,CASE WHEN json_valid(d.body) THEN d.body END body
      FROM scheduled_task_webhook_deliveries d JOIN scheduled_tasks s ON s.task_id=d.task_id
      LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id=s.thread_id
      WHERE ${active} AND d.signature_verified=1 AND d.body_truncated=0 AND d.outcome IN ('accepted','coalesced')
      AND json_extract(s.schedule_json,'$.type')='webhook' AND json_extract(s.schedule_json,'$.signature') IS NOT NULL
      AND d.received_at>=${date(now - 3 * day)} ORDER BY d.received_at DESC LIMIT 500
    ) SELECT project,thread,task,id,received,age,json_extract(body,'$.repository.full_name') repo,json_extract(body,'$.repository.html_url') url,
      coalesce(json_extract(body,'$.workflow_run.head_sha'),json_extract(body,'$.check_run.head_sha'),json_extract(body,'$.check_suite.head_sha'),json_extract(body,'$.sha')) sha,
      coalesce(json_extract(body,'$.workflow_run.conclusion'),json_extract(body,'$.check_run.conclusion'),json_extract(body,'$.check_suite.conclusion'),json_extract(body,'$.state')) state,
      coalesce(json_extract(body,'$.workflow_run.name'),json_extract(body,'$.check_run.name'),json_extract(body,'$.check_suite.app.slug'),json_extract(body,'$.context')) job,
      coalesce(json_extract(body,'$.workflow_run.updated_at'),json_extract(body,'$.check_run.completed_at'),json_extract(body,'$.check_suite.updated_at'),json_extract(body,'$.updated_at')) stamp FROM authorized`;
  const latest = new Map<string, Signal>();
  for (const row of webhooks) {
    if (typeof row.repo !== "string" || typeof row.url !== "string" || typeof row.sha !== "string")
      continue;
    const host = normalizeUrl(row.url, row.repo);
    const ids = host && fingerprint(row.project, host, row.repo, row.sha);
    const at = Date.parse(row.stamp ?? row.received);
    if (
      !ids ||
      !fresh(at, now) ||
      !fresh(Date.parse(row.received), now) ||
      (row.age != null && now - at > row.age * 60000) ||
      !["failure", "timed_out", "error", "success"].includes(row.state)
    )
      continue;
    const slot = digest([ids.key, row.task, row.job ?? ""]);
    const current = latest.get(slot);
    if (current && current.at >= at) continue;
    latest.set(slot, {
      ...ids,
      project: row.project,
      thread: row.thread,
      task: row.task,
      at,
      origin: "webhook",
      trusted: true,
      area: failureArea(row.job),
      status: row.state === "success" ? "passed" : "failed",
      stamp: digest(["hook", row.id]),
    });
  }
  result.push(...latest.values());
  const unresolved = yield* db<{
    id: string;
    match: string;
  }>`SELECT id,match FROM mac_watch_incidents
    WHERE ended=0 AND expires>${now} AND project IN (SELECT value FROM json_each(${projects}))`;
  const activeByTask = new Map(unresolved.map((r) => [r.match, r.id]));
  const jobs = yield* db<{
    project: string;
    thread: string | null;
    id: string;
    last: string;
    status: string;
    title: string;
    delivery: string | null;
  }>`
    SELECT s.project_id project,s.thread_id thread,s.task_id id,s.last_run_at last,s.last_run_status status,s.title,
      s.last_run_webhook_delivery_id delivery
    FROM scheduled_tasks s LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id=s.thread_id
    WHERE ${active} AND s.last_run_status IN ('failed','succeeded') AND s.last_run_at>=${date(now - 3 * day)}
    ORDER BY s.last_run_at DESC LIMIT 500`;
  for (const job of jobs) {
    const at = Date.parse(job.last);
    if (!fresh(at, now)) continue;
    const link = job.delivery
      ? result.find(
          (s) =>
            s.origin === "webhook" &&
            s.task === job.id &&
            s.stamp === digest(["hook", job.delivery]),
        )
      : undefined;
    const match = digest([job.project, "schedule", job.id]);
    const key = activeByTask.get(match) ?? digest([match, job.last]);
    if (job.delivery && (!link || link.status !== "failed" || job.status !== "failed")) continue;
    result.push({
      key: link?.key ?? key,
      match: link?.match ?? match,
      project: job.project,
      task: job.id,
      thread: job.thread,
      at,
      status: job.status === "failed" ? "failed" : "passed",
      origin: "schedule",
      label: clean(job.title),
      runAt: job.last,
      stamp: digest(["schedule", job.id, job.last]),
    });
  }
  return result;
});

export function correlate(events: Signal[]) {
  const groups = new Map<string, Incident>();
  for (const signal of events) {
    const { key, project, match, at, status } = signal;
    const group = groups.get(key) ?? { key, project, match, at, status, signals: [] as Signal[] };
    group.signals.push(signal);
    group.at = Math.max(group.at, at);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const watch = group.signals.find(
      (s) => s.origin === "watch" && s.trusted && s.status === "passed",
    );
    const bad = group.signals.filter((s) => s.status === "failed");
    group.status =
      watch && bad.every((s) => s.at < watch.at)
        ? "passed"
        : bad.length
          ? "failed"
          : group.signals.every((s) => s.status === "passed")
            ? "passed"
            : "pending";
  }
  return groups;
}
