import { reviewLearning } from "./ContinuousLearning.ts";
import { TaskRunId } from "@orbit/contracts";
import { runEvidence, recordedRunChecks, type EvidenceItem } from "@orbit/shared/runEvidence";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { desktopRouting } from "../agents/SpecialistRouting.ts";
import { requireOperateScope } from "../http.ts";
import { TaskRunService } from "../taskRuns/TaskRunService.ts";

// Save counts and a known verification recipe only. Never retain argv, output or prompts.
const safeRecipe =
  /^(?:(?:npm|yarn|pnpm|bun)(?: run)? (?:test|build|typecheck|lint)|cargo (?:test|check|build|clippy)|swift (?:test|build)|pytest|go test \.\/\.\.\.)$/;
export function reviewOutcome(status: string, items: EvidenceItem[], required: readonly string[] = []) {
  const checks = recordedRunChecks(items);
  const evidence = runEvidence(
    status === "completed" ? "done" : status === "failed" ? "failed" : null,
    items, {required},
  );
  const command = evidence?.verifiedCommand?.trim();
  return {
    verdict: evidence?.label ?? "Interrupted",
    passed: checks.filter((c) => c.passed).length,
    failed: checks.filter((c) => !c.passed && !c.inconclusive).length,
    recipe: command && safeRecipe.test(command) ? command : null,
  };
}

const init = Effect.fn("lessons.init")(function* (db: SqlClient.SqlClient) {
  yield* db`CREATE TABLE IF NOT EXISTS mac_review_cursor(id INTEGER PRIMARY KEY, last_task TEXT, scanned INTEGER NOT NULL)`;
  yield* db`CREATE TABLE IF NOT EXISTS mac_skill_candidates(
    project TEXT NOT NULL, recipe TEXT NOT NULL, evidence TEXT NOT NULL,
    reviewed INTEGER NOT NULL, PRIMARY KEY(project,recipe))`;
  yield* db`CREATE TABLE IF NOT EXISTS mac_run_lessons(
    task_run TEXT PRIMARY KEY, runtime TEXT NOT NULL, revision TEXT NOT NULL,
    verdict TEXT NOT NULL, passed INTEGER NOT NULL, failed INTEGER NOT NULL, recipe TEXT)`;
});

// The paused worker owns this snapshot. Never install, execute or rewrite skills.
export const curateVerified = Effect.fn("lessons.curate")(function* () {
  const db = yield* SqlClient.SqlClient;
  yield* db.withTransaction(
    Effect.gen(function* () {
      yield* db`DELETE FROM mac_skill_candidates`;
      yield* db`INSERT INTO mac_skill_candidates(project,recipe,evidence,reviewed)
      SELECT r.project_id,l.recipe,json_group_object(l.task_run,l.revision),unixepoch()*1000
      FROM mac_run_lessons l JOIN task_runs r ON r.id=l.task_run
      JOIN orchestration_v2_projection_runs a ON a.run_id=l.runtime AND a.thread_id=r.thread_id
      JOIN orchestration_v2_projection_threads t ON t.thread_id=r.thread_id AND t.project_id=r.project_id
      JOIN projection_projects p ON p.project_id=r.project_id
      WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL
        AND l.recipe IS NOT NULL AND l.verdict='Verified' AND a.status='completed'
        AND l.revision='oi2|' || a.run_id || '|' || a.status || '|' || a.completed_at
      GROUP BY r.project_id,l.recipe HAVING COUNT(DISTINCT r.task_id)>=2`;
    }),
  );
});

export const reviewCompleted = Effect.fn("lessons.reviewCompleted")(function* () {
  const db = yield* SqlClient.SqlClient;
  const tasks = yield* TaskRunService;
  yield* init(db);
  // A single bounded page per sweep. Persist progress before going idle so a
  // restart cannot starve older terminal assignments. Never import chat text.
  const [cursor] = yield* db<{
    last_task: string;
    scanned: number;
  }>`SELECT last_task,scanned FROM mac_review_cursor WHERE id=1 AND last_task IN (SELECT id FROM task_runs)`;
  const scanned = cursor?.scanned ?? 0;
  const { runs, more } = yield* tasks.list({
    history: {
      limit: 50,
      ...(cursor ? { before: TaskRunId.make(cursor.last_task) } : {}),
    },
  });
  // Give recent completions a share of the same eight reviews while a
  // long backfill is in progress. Only the older page advances the cursor.
  const recent = scanned >= 50 ? (yield* tasks.list({ history: { limit: 8 } })).runs : [];
  let examined = 0;
  const known = yield* db<{
    task_run: string;
    revision: string;
  }>`SELECT task_run,revision FROM mac_run_lessons
    WHERE ${db.in("task_run", [...recent, ...runs].map(r => r.id))}`;
  const previous = new Map(known.map((r) => [r.task_run, r.revision]));
  let count = 0;
  for (const [index, run] of [...recent, ...runs].entries()) {
    if (index >= recent.length) examined++;
    else if (count >= 4) continue;
    const h = run.history;
    if (
      !h?.available ||
      !h.runtimeId ||
      !h.completedAt ||
      !h.status ||
      !["completed", "failed", "interrupted"].includes(h.status)
    )
      continue;
    const revision = ["oi2", h.runtimeId, h.status, h.completedAt].join("|");
    if (previous.get(run.id) === revision) continue;
    const items = yield* db<{
      position: number;
      type: string;
      run_id:string;
      input: string | null;
      exitCode: number | null;
      status: string;
      bad: number | null;
      revision_input:string|null; revision_result:string|null; bound:number;
    }>`
      SELECT ordinal AS position,run_id,type,json_extract(payload_json,'$.input') AS input,
        json_extract(payload_json,'$.verification.input') AS revision_input,
        json_extract(payload_json,'$.verification.result') AS revision_result,
        json_type(payload_json,'$.verification') IS NOT NULL AS bound,
        json_extract(payload_json,'$.exitCode') AS exitCode,status,
        json_extract(payload_json,'$.outputIndicatesFailure') AS bad
      FROM orchestration_v2_projection_turn_items t
      WHERE ${db.in("t.run_id",h.runtimeIds)} AND thread_id=${run.threadId}
        AND (type='file_change' OR (parent_item_id IS NULL AND type='command_execution'))
      ORDER BY (SELECT r.ordinal FROM orchestration_v2_projection_runs r WHERE r.run_id=t.run_id AND r.thread_id=t.thread_id),t.ordinal`;
    const outcome = reviewOutcome(
      h.status,
      items.map((row,position) => ({
        position,
        item: { ...row, runId:row.run_id, outputIndicatesFailure: row.bad === 1,
          ...(row.bound ? {verification:{input:row.revision_input,result:row.revision_result}} : {}) },
      })),
      run.skillContext?.requiredChecks,
    );
    yield* db`INSERT INTO mac_run_lessons VALUES(${run.id},${h.runtimeId},${revision},${outcome.verdict},
      ${outcome.passed},${outcome.failed},${outcome.recipe})
      ON CONFLICT(task_run) DO UPDATE SET runtime=excluded.runtime,revision=excluded.revision,
        verdict=excluded.verdict,passed=excluded.passed,failed=excluded.failed,recipe=excluded.recipe`;
    previous.set(run.id, revision);
    if (++count >= 8) break;
  }
  const last = runs[examined - 1];
  if (last && (more || examined < runs.length)) {
    yield* db`INSERT OR REPLACE INTO mac_review_cursor VALUES(1,${last.id},${scanned + examined})`;
  } else yield* db`DELETE FROM mac_review_cursor`;
  yield* db`DELETE FROM mac_run_lessons WHERE task_run NOT IN (SELECT id FROM task_runs)`;
  yield* curateVerified();
  if(desktopRouting) yield* reviewLearning(db);
});

export function lessonSweep() {
  let next = 0;
  return Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (now < next) return;
    next = now + 60_000;
    yield* reviewCompleted();
  });
}

export const lessonRoute = HttpRouter.add(
  "GET",
  "/api/rag/run-lessons",
  requireOperateScope(
    Effect.gen(function* () {
      if (!desktopRouting) return HttpServerResponse.empty({ status: 404 });
      const db = yield* SqlClient.SqlClient;
      yield* init(db);
      const rows =
        yield* db`SELECT r.id,r.task_id AS task,r.project_id AS project,r.thread_id AS thread,
      l.verdict,l.passed,l.failed,l.recipe,r.started_at AS started,c.reviewed AS curatedAt
      FROM mac_run_lessons l JOIN task_runs r ON r.id=l.task_run
      JOIN orchestration_v2_projection_threads t ON t.thread_id=r.thread_id AND t.deleted_at IS NULL
      JOIN projection_projects p ON p.project_id=r.project_id AND p.deleted_at IS NULL
      JOIN orchestration_v2_projection_runs a ON a.run_id=l.runtime AND a.thread_id=r.thread_id
      LEFT JOIN mac_skill_candidates c ON c.project=r.project_id AND c.recipe=l.recipe
        AND EXISTS(SELECT 1 FROM json_each(c.evidence) WHERE key=l.task_run AND value=l.revision)
      WHERE t.archived_at IS NULL AND p.archived_at IS NULL AND t.project_id=r.project_id AND a.status IN ('completed','failed','interrupted') AND l.revision = 'oi2|' || a.run_id || '|' || a.status || '|' || a.completed_at
      ORDER BY r.started_at DESC,r.rowid DESC LIMIT 500`;
      const [cursor] = yield* db<{scanned:number}>`SELECT scanned FROM mac_review_cursor WHERE id=1`;
      return HttpServerResponse.jsonUnsafe({ rows, scanned:cursor?.scanned ?? 0 }, { headers: { "cache-control": "no-store" } });
    }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 }))),
  ),
);
