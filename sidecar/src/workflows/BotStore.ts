import { randomUuidV4 } from "@orbit/provider-core/server/randomUuid";
import * as Effect from "effect/Effect";
import type { BotIssue, BugBot, BugCase } from "@orbit/shared/bugBot";
import type { DB } from "./OperationStore.ts";
import { issueKey, BotProblem } from "./BotGit.ts";

export const initBots = Effect.fn("bots.init")(function* (db: DB) {
  yield* db`CREATE TABLE IF NOT EXISTS orbit_bug_bots (
    id TEXT PRIMARY KEY, project TEXT NOT NULL, version INTEGER NOT NULL, payload TEXT NOT NULL)`;
  yield* db`CREATE TABLE IF NOT EXISTS orbit_bug_cases (
    id TEXT PRIMARY KEY, bot TEXT NOT NULL, issue_key TEXT UNIQUE NOT NULL, version INTEGER NOT NULL,
    status TEXT NOT NULL, updated INTEGER NOT NULL, payload TEXT NOT NULL)`;
  yield* db`CREATE INDEX IF NOT EXISTS orbit_bug_status ON orbit_bug_cases(bot,status,updated)`;
});
export type SavedBot = BugBot & { workerKey: string; reviewerKey: string };
const encode = (value: unknown) => JSON.stringify(value);
const decodeBot = (raw: string) => JSON.parse(raw) as SavedBot;
const decodeCase = (raw: string) => JSON.parse(raw) as BugCase;
export const botList = Effect.fn("bots.list")(function* (db: DB) {
  const rows = yield* db<{
    payload: string;
  }>`SELECT payload FROM orbit_bug_bots ORDER BY rowid DESC`;
  return rows.map((r) => decodeBot(r.payload));
});
export const projects = Effect.fn("bots.projects")(function* (db: DB) {
  return yield* db<{
    id: string;
    name: string;
    root: string;
  }>`SELECT project_id AS id,title AS name,workspace_root AS root FROM projection_projects
    WHERE deleted_at IS NULL AND archived_at IS NULL ORDER BY title`;
});
export const cases = Effect.fn("bots.cases")(function* (db: DB, active = false) {
  const rows = yield* db<{ payload: string }>`SELECT payload FROM orbit_bug_cases
    WHERE ${active ? 1 : 0}=0 OR status IN ('queued','running','publishing','watching') ORDER BY updated DESC`;
  return rows.map((r) => decodeCase(r.payload));
});
export const saveBot = Effect.fn("bots.save")(function* (db: DB, bot: SavedBot, config = false) {
  const next = { ...bot, version: bot.version + 1 };
  const rows =
    bot.version === 0
      ? yield* db`INSERT INTO orbit_bug_bots VALUES (${bot.id},${bot.project},1,${encode(next)}) RETURNING id`
      : yield* db`UPDATE orbit_bug_bots SET version=${next.version},payload=${encode(next)}
        WHERE id=${bot.id} AND version=${bot.version} AND (${config ? 1 : 0}=0 OR NOT EXISTS (
          SELECT 1 FROM orbit_bug_cases WHERE bot=${bot.id} AND status NOT IN ('closed','intake')
        )) RETURNING id`;
  if (!rows.length)
    return yield* Effect.fail(new BotProblem("Bot changed. Refresh before continuing."));
  bot.version = next.version;
});
export const saveCase = Effect.fn("bots.saveCase")(function* (
  db: DB,
  run: BugCase,
  now: number,
  enabledVersion?: number,
) {
  const next = { ...run, updated: now, version: run.version + 1 };
  const rows =
    yield* db`UPDATE orbit_bug_cases SET version=${next.version},payload=${encode(next)},status=${next.status},updated=${now}
    WHERE id=${run.id} AND version=${run.version} AND (${enabledVersion ?? null} IS NULL OR EXISTS (
      SELECT 1 FROM orbit_bug_bots WHERE id=${run.bot} AND version=${enabledVersion ?? null} AND json_extract(payload,'$.paused')=0
    )) RETURNING id`;
  if (!rows.length)
    return yield* Effect.fail(new BotProblem("Run or bot changed. Refresh before continuing."));
  Object.assign(run, next);
});
export const intake = Effect.fn("bots.intake")(function* (
  db: DB,
  bot: BugBot,
  issue: BotIssue,
  now: number,
) {
  const key = issueKey(bot, issue);
  const run: BugCase = {
    id: yield* randomUuidV4,
    bot: bot.id,
    key,
    issue,
    expectation: "",
    created: now,
    updated: now,
    version: 1,
    status: "intake",
    next: "reproduce",
    note: issue.owner
      ? "Already assigned to " + issue.owner + ". Check ownership first."
      : "Review the report before starting.",
    attempts: [],
    interventions: 0,
    regression: false,
  };
  const added =
    yield* db`INSERT OR IGNORE INTO orbit_bug_cases SELECT ${run.id},${bot.id},${key},1,'intake',${now},${encode(run)}
    FROM orbit_bug_bots WHERE id=${bot.id} AND version=${bot.version} AND json_extract(payload,'$.paused')=0 RETURNING id`;
  if (added.length) return { id: run.id, added: true };
  const [existing] = yield* db<{
    id: string;
  }>`SELECT id FROM orbit_bug_cases WHERE issue_key=${key}`;
  if (!existing) return yield* Effect.fail(new BotProblem("Bot paused or changed during intake."));
  return { id: existing.id, added: false };
});
