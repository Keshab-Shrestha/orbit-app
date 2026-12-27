import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { WatchMode } from "@orbit/contracts";
import { day, digest, clean, calendarDays } from "./Signals.ts";
import type { DB, Incident, Scope } from "./WatchSignals.ts";

const short = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300));
export const watchPreferences = Schema.Struct({
  focus: Schema.optionalKey(short),
  quiet: Schema.Boolean,
  paused: Schema.Boolean,
  muted: Schema.Boolean,
  related: Schema.Boolean,
  hidden: Schema.Array(short).check(Schema.isMaxLength(5000)),
});
export const command = Schema.Struct({
  ...watchPreferences.fields,
  action: Schema.Literals([
    "read",
    "scan",
    "observe",
    "suggest",
    "draft",
    "off",
    "goal",
    "clear",
    "advance",
    "undo",
    "useful",
    "dismiss",
    "snooze",
    "open",
  ]),
  project: Schema.optionalKey(short),
  revision: Schema.optionalKey(Schema.Int),
  title: Schema.optionalKey(short),
  due: Schema.optionalKey(short),
  total: Schema.optionalKey(Schema.Int),
  id: Schema.optionalKey(short),
});
export type Command = typeof command.Type;
export type Policy = Scope & {
  mode: WatchMode;
  title: string;
  due: string;
  total: number;
  done: number;
  started: number;
  changed: number;
};
export type Project = { project: string; identity: string; related: boolean; available: boolean };
export type RecordRow = {
  id: string;
  project: string;
  match: string;
  opened: number;
  expires: number;
  ended: number;
  state: string;
  decision: string;
  revision: number;
  until_at: number;
  useful: number;
  dismissed: number;
  queued: number;
  drafted: number;
  draft: string;
  approved: number;
  observed: number;
  ready: number;
};

export const init = Effect.fn("personal.storage")(function* (db: DB) {
  yield* db`CREATE TABLE IF NOT EXISTS mac_watch_policy(
    project TEXT PRIMARY KEY,identity TEXT NOT NULL,revision INTEGER NOT NULL,mode TEXT NOT NULL,
    approved INTEGER NOT NULL,expires INTEGER NOT NULL,title TEXT NOT NULL DEFAULT '',due TEXT NOT NULL DEFAULT '',
    total INTEGER NOT NULL DEFAULT 0,done INTEGER NOT NULL DEFAULT 0,started INTEGER NOT NULL DEFAULT 0,changed INTEGER NOT NULL DEFAULT 0)`;
  yield* db`CREATE TABLE IF NOT EXISTS mac_watch_incidents(
    id TEXT PRIMARY KEY,project TEXT NOT NULL,match TEXT NOT NULL,opened INTEGER NOT NULL,expires INTEGER NOT NULL,
    ended INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL DEFAULT 'open',decision TEXT NOT NULL DEFAULT 'Observed',
    revision INTEGER NOT NULL DEFAULT 0,until_at INTEGER NOT NULL DEFAULT 0,useful INTEGER NOT NULL DEFAULT 0,
    dismissed INTEGER NOT NULL DEFAULT 0,queued INTEGER NOT NULL DEFAULT 0,drafted INTEGER NOT NULL DEFAULT 0,
    draft TEXT NOT NULL DEFAULT '',approved INTEGER NOT NULL DEFAULT 0,observed INTEGER NOT NULL DEFAULT 0,ready INTEGER NOT NULL DEFAULT 0)`;
  yield* db`CREATE TABLE IF NOT EXISTS mac_watch_sources(
    stamp TEXT PRIMARY KEY,incident TEXT NOT NULL,origin TEXT NOT NULL,at INTEGER NOT NULL,
    FOREIGN KEY(incident) REFERENCES mac_watch_incidents(id) ON DELETE CASCADE)`;
  yield* db`CREATE INDEX IF NOT EXISTS mac_watch_sources_owner ON mac_watch_sources(incident)`;
  yield* db`CREATE TABLE IF NOT EXISTS mac_watch_history(
    project TEXT NOT NULL,at INTEGER NOT NULL,event TEXT NOT NULL,incident TEXT NOT NULL,revision INTEGER NOT NULL)`;
  yield* db`CREATE INDEX IF NOT EXISTS mac_watch_recent ON mac_watch_history(project,at)`;
});
export const projects = Effect.fn("personal.projects")(function* (db: DB) {
  const [exists] = yield* db`SELECT 1 FROM sqlite_master WHERE name='mac_continuity'`;
  const continuity = exists
    ? db.literal("LEFT JOIN mac_continuity c ON c.project=p.project_id")
    : db.literal("LEFT JOIN (SELECT 0 AS enabled) c ON 0");
  const rows = yield* db<{ project: string; created: string; root: string; enabled: number }>`
    SELECT p.project_id project,p.created_at created,p.workspace_root root,c.enabled
    FROM projection_projects p ${continuity}
    WHERE p.archived_at IS NULL AND p.deleted_at IS NULL`;
  return rows.map((row) => ({
    project: row.project,
    identity: digest([row.project, row.created, row.root]),
    related: row.enabled === 1,
    available: true,
  }));
});
export const policies = (db: DB) => db<Policy>`SELECT * FROM mac_watch_policy`;
export const audit = (
  db: DB,
  scope: Scope,
  now: number,
  event: string,
  key = "",
) => db`INSERT INTO mac_watch_history(project,at,event,incident,revision)
  VALUES(${scope.project},${now},${event},${key},${scope.revision})`;
export const invalidate = Effect.fn("personal.invalidate")(function* (
  db: DB,
  p: Policy,
  now: number,
  reason: string,
) {
  yield* db`UPDATE mac_watch_incidents SET queued=0,ready=0,decision='Stopped',draft='' WHERE project=${p.project} AND state='open'`;
  yield* db`UPDATE mac_watch_policy SET mode='off',expires=0,approved=0,revision=revision+1 WHERE project=${p.project}`;
  yield* audit(db, p, now, reason);
});
export const change = Effect.fn("personal.change")(function* (
  db: DB,
  input: Command,
  project: Project | undefined,
  p: Policy | undefined,
  now: number,
) {
  const { action, revision } = input;
  if (!project || revision !== (p?.revision ?? 0)) return false;
  const id = project.project;
  if (action === "off" && p) {
    yield* invalidate(db, p, now, "Monitoring stopped and pending drafts cancelled");
    yield* db`UPDATE mac_watch_policy SET title='',total=0,done=0,due='' WHERE project=${id}`;
    return true;
  }
  if (
    !project.available ||
    (input.paused && action !== "observe" && action !== "suggest" && action !== "clear")
  )
    return false;
  if (action === "observe" || action === "suggest" || action === "draft") {
    if (action !== "observe" && (!p || p.mode === "off" || p.identity !== project.identity))
      return false;
    if (action === "draft" && (p?.mode !== "suggest" || input.muted)) return false;
    if (p && p.identity !== project.identity) {
      yield* db`DELETE FROM mac_watch_sources WHERE incident IN (SELECT id FROM mac_watch_incidents WHERE project=${id})`;
      yield* db`DELETE FROM mac_watch_incidents WHERE project=${id}`;
      yield* db`DELETE FROM mac_watch_history WHERE project=${id}`;
      yield* db`DELETE FROM mac_watch_policy WHERE project=${id}`;
    }
    const next = {
      project: id,
      identity: project.identity,
      mode: action,
      revision: revision + 1,
      approved: action === "draft" ? now : 0,
      expires: action === "draft" ? now + 7 * day : 0,
    };
    yield* db`INSERT INTO mac_watch_policy(project,identity,revision,mode,approved,expires)
      VALUES(${id},${project.identity},${next.revision},${action},${next.approved},${next.expires})
      ON CONFLICT(project) DO UPDATE SET identity=excluded.identity,revision=excluded.revision,
        mode=excluded.mode,approved=excluded.approved,expires=excluded.expires`;
    yield* db`UPDATE mac_watch_incidents SET queued=0,ready=0,decision='Review scope' WHERE project=${id} AND state='open'`;
    yield* audit(
      db,
      next,
      now,
      action === "draft"
        ? "Approved local build drafts for 7 days"
        : action === "suggest"
          ? "Suggestions only · automatic drafts disabled"
          : "Observation only · automatic drafts disabled",
    );
    return true;
  }
  if (!p || p.mode === "off" || p.identity !== project.identity) return false;
  if (action === "goal" || action === "clear") {
    const title = action === "goal" ? clean(input.title ?? "") : "";
    const total = action === "goal" ? (input.total ?? 0) : 0;
    const due = action === "goal" ? (input.due ?? "") : "";
    if (
      action === "goal" &&
      (p.title || !title || total < 1 || total > 10000 || calendarDays(due, now) === null)
    )
      return false;
    yield* db`UPDATE mac_watch_policy SET title=${title},total=${total},done=0,due=${due},started=${now},changed=${now},revision=revision+1 WHERE project=${id}`;
    yield* audit(db, p, now, title ? "Objective saved" : "Objective cleared");
    return true;
  }
  if (action === "advance" || action === "undo") {
    const done = p.done + (action === "advance" ? 1 : -1);
    if (!p.title || done < 0 || done > p.total) return false;
    yield* db`UPDATE mac_watch_policy SET done=${done},changed=${now},revision=revision+1 WHERE project=${id}`;
    yield* audit(
      db,
      p,
      now,
      done === p.total ? "Objective completed" : "Objective progress updated",
    );
    return true;
  }
  if (!input.id || p.mode === "observe") return false;
  const [row] =
    yield* db<RecordRow>`SELECT * FROM mac_watch_incidents WHERE id=${input.id} AND project=${id} AND state='open' AND expires>${now}`;
  if (!row) return false;
  if (action === "dismiss" || action === "snooze") {
    const dismissed = action === "dismiss";
    yield* db`UPDATE mac_watch_incidents SET until_at=${dismissed ? row.expires : now + 3600000},dismissed=${Number(dismissed)},
      queued=0,ready=0,decision='Quiet' WHERE id=${row.id}`;
    yield* audit(db, p, now, dismissed ? "Dismissed" : "Snoozed", row.id);
  } else if (action === "useful" && !row.useful) {
    yield* db`UPDATE mac_watch_incidents SET useful=1 WHERE id=${row.id}`;
    yield* audit(db, p, now, "Marked useful", row.id);
  } else if (action === "open") {
    yield* audit(db, p, now, "Source opened", row.id);
  } else return false;
  return true;
});

function draft(event: Incident) {
  const watch = event.signals.find(
    (s) => s.origin === "watch" && s.trusted && s.status === "failed",
  );
  const sha = event.signals.find((s) => s.revision)?.revision;
  const evidence = watch?.checks
    ? watch.checks + " failed or cancelled checks on PR #" + watch.pr
    : "A signed build notification reported a failure";
  const area =
    event.signals.find((s) => s.trusted && s.area && s.area !== "check" && s.status === "failed")
      ?.area ?? "check";
  const focus = {
    formatting:
      "Check the formatter or lint rule on the first reported file. Compare the tool version with the last passing revision.",
    build:
      "Start with the first compiler or type error. Compare the runtime, dependency lockfile and generated files against the last passing build.",
    tests:
      "Locate the first failing assertion. Compare the test inputs and runner environment with the last passing run before classifying a flaky test.",
    release:
      "Check whether the artifact was published before the failure. Inspect signing and approval status without retrying the release.",
    check:
      "Compare the first failing check with its last green run. Check for a changed dependency, a runner outage or a failing assertion.",
  };
  return [
    evidence + " at " + sha + ". The root cause is unconfirmed.",
    focus[area],
    "Confirm the failing revision before proposing a fix. No retry or external change has been made.",
  ].join("\n");
}
export const reconcile = Effect.fn("personal.reconcile")(function* (
  db: DB,
  scopes: Policy[],
  groups: Map<string, Incident>,
  now: number,
  quiet: boolean,
  dispatch: boolean,
) {
  const existing = yield* db<RecordRow>`SELECT * FROM mac_watch_incidents WHERE ended=0`;
  const allowed = new Map(scopes.map((s) => [s.project, s]));
  for (const row of existing) {
    const scope = allowed.get(row.project);
    if (!scope) continue;
    const group = groups.get(row.id);
    const state =
      row.expires <= now
        ? "expired"
        : !group
          ? "withdrawn"
          : group.status === "passed"
            ? "resolved"
            : "";
    if (!state) {
      if (group?.status === "pending" && (row.queued || row.ready)) {
        yield* db`UPDATE mac_watch_incidents SET queued=0,ready=0,decision='Awaiting checks' WHERE id=${row.id}`;
        yield* audit(db, scope, now, "Awaiting checks", row.id);
      }
      continue;
    }
    yield* db`UPDATE mac_watch_incidents SET state=${state},ended=${now},queued=0,ready=0,decision=${state} WHERE id=${row.id}`;
    yield* audit(db, scope, now, state, row.id);
  }
  for (const event of groups.values()) {
    const p = allowed.get(event.project);
    if (!p || event.status !== "failed") continue;
    const first = Math.min(
      now,
      ...event.signals.filter((s) => s.status === "failed").map((s) => s.at),
    );
    const [created] =
      yield* db`INSERT OR IGNORE INTO mac_watch_incidents(id,project,match,opened,expires,observed)
      VALUES(${event.key},${event.project},${event.match},${first},${first + 3 * day},${now}) RETURNING id`;
    const [row] = yield* db<RecordRow>`SELECT * FROM mac_watch_incidents WHERE id=${event.key}`;
    if (!row || row.expires <= now) continue;
    if (row.ended) {
      if (row.state === "resolved" && event.at <= row.ended) continue;
      yield* db`UPDATE mac_watch_incidents SET ended=0,state='open',decision='Reopened' WHERE id=${event.key}`;
      yield* audit(db, p, now, "Reopened", event.key);
    }
    if (created) yield* audit(db, p, now, "Observed", event.key);
    for (const s of event.signals) {
      yield* db`INSERT OR IGNORE INTO mac_watch_sources VALUES(${s.stamp},${event.key},${s.origin},${s.at})`;
    }
    const actionable = event.signals.some(
      (s) => s.status === "failed" && s.trusted && s.at > now - day,
    );
    const visible = p.mode !== "observe" && !quiet && row.until_at <= now;
    const approved =
      visible &&
      actionable &&
      p.mode === "draft" &&
      p.expires > now &&
      p.approved <= now &&
      !row.drafted;
    const ready =
      approved && row.queued && row.revision === p.revision && row.queued + 10000 <= now;
    if (dispatch && ready) {
      const [receipt] =
        yield* db`UPDATE mac_watch_incidents SET draft=${draft(event)},drafted=${now},approved=${p.approved},
        queued=0,ready=1,decision='Draft prepared' WHERE id=${event.key} AND drafted=0 AND state='open' AND expires>${now}
        AND revision=${p.revision} AND EXISTS(SELECT 1 FROM mac_watch_policy WHERE project=${p.project} AND mode='draft'
          AND revision=${p.revision} AND approved=${p.approved} AND expires>${now} AND identity=${p.identity}) RETURNING id`;
      if (receipt) yield* audit(db, p, now, "Local diagnosis prepared", event.key);
      continue;
    }
    const queued = approved ? (row.revision === p.revision && row.queued) || now : 0;
    const decision = !visible
      ? "Observed quietly"
      : row.draft
        ? "Draft prepared"
        : queued
          ? "Draft queued"
          : "Suggested";
    if (
      row.decision !== decision ||
      row.queued !== queued ||
      row.revision !== p.revision ||
      row.ready !== Number(visible)
    ) {
      yield* db`UPDATE mac_watch_incidents SET decision=${decision},queued=${queued},revision=${p.revision},ready=${Number(visible)} WHERE id=${event.key}`;
      if (row.decision !== decision) yield* audit(db, p, now, decision, event.key);
    }
  }
});
