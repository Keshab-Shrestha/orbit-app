// @effect-diagnostics nodeBuiltinImport:off -- Read-only path to the Rust task store.
import * as DateTime from "effect/DateTime";
import { measuredWork, type Measurements } from "../improve/MeasuredWork.ts";
import { revisions } from "../improve/RunVersions.ts";
import { correction } from "../improve/Patterns.ts";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as SqlClient from "effect/sql/SqlClient";
import { TASK_CATEGORIES } from "@orbit/contracts";
import {
  summarizePerformance,
  type AgentOutcome,
  type LearningSample,
} from "@orbit/shared/agentPerformance";

type Board = {
  root?: string;
  familySize?: number;
  rating_note?: string | null;
  updated_at?:number;
  id: string;
  agent_id: string;
  state: string;
  rating: number | null;
  labels: string;
};
type Sample = {
  project_id: string;
  skill_context: string | null;
  started_at: string;
  completed_at: string;
  recipe: string | null;
  previousProject: number;
  hasRevision: number;
  task_id: string;
  agent_id: string;
  task_title: string | null;
  provider: string;
  instance: string | null;
  requested: string | null;
  model: string | null;
  status: string;
  verdict: string | null;
  retries: number;
  revised: number;
  answers: number;
  duration: number | null;
  tokens: number | null;
  problem: string | null;
  usage_detail: string | null;
  footer: string | null;
  limited: number;
};

export function category(text: string, labels: string[] = []) {
  for (const label of labels) {
    const category = TASK_CATEGORIES.find((c) => label === "cat:" + c);
    if (category) return category;
  }
  if (/\b(research|sources?|citations?|investigate|compare|evidence|studies)\b/i.test(text))
    return "research";
  if (
    /\b(translate|translation|glossary|rewrite|copywriting|draft|proofread|article|email|documentation)\b/i.test(
      text,
    )
  )
    return "writing";
  if (
    /\b(architecture|refactor|implement|design|debug|code|audit|review|verify|analysis|analy[sz]e|security|database|fix|build|develop|plan)\b/i.test(
      text,
    )
  )
    return "deep";
  if (/\b(quick|list|lookup|rename|format|short|simple|extract)\b/i.test(text)) return "quick";
  return "other";
}

function evaluate(
  home: string,
  rows: readonly Sample[],
  feedback?: LearningSample[],
  details?: Measurements,
  families = false,
  discovery?:Map<string,{title:string;review:number|null}>,
): AgentOutcome[] {
  if (!rows.length) return [];
  const store = new DatabaseSync(join(home, "orbit.sqlite"), { readOnly: true });
  try {
    const board = store
      .prepare(
        feedback || families
          ? `WITH RECURSIVE parents(leaf,id,parent_id,depth) AS (
          SELECT id,id,parent_id,0 FROM tasks WHERE id IN (SELECT value FROM json_each(?))
          UNION ALL
          SELECT p.leaf,t.id,t.parent_id,p.depth+1 FROM parents p JOIN tasks t ON t.id=p.parent_id WHERE p.depth<32
        )
         , descendants(root,id) AS (
          SELECT DISTINCT id,id FROM parents WHERE parent_id IS NULL
          UNION SELECT d.root,t.id FROM tasks t JOIN descendants d ON t.parent_id=d.id
        ), sizes AS (SELECT root,COUNT(*) AS n FROM descendants GROUP BY root)
        SELECT t.id,t.agent_id,t.state,t.rating,t.rating_note,t.labels,t.updated_at,p.id AS root,
          (SELECT n FROM sizes WHERE root=p.id) AS familySize FROM parents p JOIN tasks t ON t.id=p.leaf WHERE p.parent_id IS NULL`
          : "SELECT id,agent_id,state,rating,labels FROM tasks WHERE id IN (SELECT value FROM json_each(?))",
      )
      .all(JSON.stringify(rows.map((r) => r.task_id))) as Board[];
    const tasks = new Map(board.map((t) => [t.id, t]));
    const results: AgentOutcome[] = [];
    for (const row of rows) {
      const task = tasks.get(row.task_id);
      if (
        !task ||
        task.agent_id !== row.agent_id ||
        task.state === "held" ||
        task.state === "queued" ||
        task.state === "running"
      )
        continue;
      if (["Stale","Evidence stale","Check required","Needs approval"].includes(row.verdict??"")) continue;
      const failed =
        row.status === "failed" || task.state === "failed" || row.verdict === "Check failed";
      const provider =
        row.status === "failed" &&
        /^(usage_limit|transport_error|provider_error|auth_error|authentication_error|rate_limit|context_limit|quota_exceeded)$/.test(
          row.problem ?? "",
        );
      const outcome = provider ? "provider" : failed ? "failed" : "completed";
      const intervention = !!(row.revised || row.answers);
      const issue = provider
        ? null
        : row.verdict === "Check failed"
          ? "Failed verification"
          : row.problem === "validation_error"
            ? "Invalid request"
            : row.revised
              ? "Changes requested"
              : task.rating !== null && task.rating <= 2
                ? "Low rating"
                : null;
      const outcomeRow: AgentOutcome = {
        ...(families && task.root ? { family: task.root } : {}),
        agent: row.agent_id,
        category: category(row.task_title ?? "", JSON.parse(task.labels)),
        instance: row.instance,
        requested: row.requested,
        model: row.provider + " · " + (row.model ?? "Unknown"),
        outcome,
        verified: !failed && row.verdict === "Verified",
        accepted: !failed && task.state === "done",
        firstPass: !failed && !intervention && !row.retries,
        intervention,
        durationMs: row.duration !== null && row.duration > 0 ? Math.round(row.duration) : null,
        tokens: row.tokens,
        rating: task.rating,
        issue,
      };
      results.push(outcomeRow);
      const measured =
        details && task.root && !row.previousProject && ["done", "failed"].includes(task.state)
          ? measuredWork(details, outcomeRow, row, task.root,task.familySize)
          : null;
      if (
        !feedback ||
        provider ||
        !task.root ||
        row.previousProject ||
        !["done", "failed"].includes(task.state) ||
        !row.instance ||
        !(row.model ?? row.requested)
      )
        continue;
      const note = task.rating_note ?? "";
      if (
        /\b(cancel(?:led|ed)?|outage|disconnected|rate.limit|quota|network|credentials?|authorization|billing|timeout|permission denied)\b/i.test(
          note,
        ) ||
        /^(cancelled|interrupted|timeout|network_error|access_denied|configuration_error)$/.test(
          row.problem ?? "",
        )
      )
        continue;
      const poor = task.rating !== null && task.rating <= 2;
      const problem = correction(note, outcomeRow.issue, failed || poor, !!row.revised);
      const started = Date.parse(row.started_at),
        ended = Date.parse(row.completed_at);
      if (!Number.isFinite(started) || !Number.isFinite(ended) || ended < started) continue;
      if (measured) {
        measured.eligible = true;
        measured.issue = problem ?? measured.issue;
        measured.recipe = outcomeRow.verified ? row.recipe : null;
      }
      if(discovery && row.task_title){
        const delay=(task.updated_at??0)-ended;
        discovery.set(task.id,{title:row.task_title,review:delay>=0&&delay<=86400000?delay:null});
      }
      feedback.push({
        task: task.id,
        root: task.root,
        project: row.project_id,
        agent: row.agent_id,
        category: outcomeRow.category,
        instance: row.instance,
        model: (row.model ?? row.requested)!,
        started,
        ended,
        approved: outcomeRow.accepted && !poor,
        failed: failed || poor,
        first: outcomeRow.firstPass && !poor,
        intervention,
        verified: outcomeRow.verified,
        rating: task.rating,
        issue: problem,
        recipe: outcomeRow.verified ? row.recipe : null,
        ...revisions(row.hasRevision ? null : row.skill_context),
        duration: outcomeRow.durationMs,
        tokens: row.tokens,
      });
    }
    return results;
  } finally {
    store.close();
  }
}

const orbitHome = () => process.env.ORBIT_HOME;

export const agentOutcomes = Effect.fn("agents.outcomes")(function* (
  db: SqlClient.SqlClient,
  project: string | null,
  feedback?: LearningSample[],
  details?: Measurements,
  discovery?:Map<string,{title:string;review:number|null}>,
  reportDays?:number,
) {
  const home = orbitHome();
  if (!home) return [];
  const now = yield* Clock.currentTimeMillis;
  const since = DateTime.formatIso(DateTime.makeUnsafe(now - (reportDays??30) * 86400000));
  const until = DateTime.formatIso(DateTime.makeUnsafe(now));
  const [lessons] =
    yield* db`SELECT 1 FROM sqlite_master WHERE type='table' AND name='mac_run_lessons'`;
  const [goals] = yield* db`SELECT 1 FROM sqlite_master WHERE type='table' AND name='goals'`;
  const verdict = lessons
    ? db`(SELECT verdict FROM mac_run_lessons l WHERE l.task_run=b.id AND l.runtime=r.run_id
    AND l.revision='oi2|' || r.run_id || '|' || r.status || '|' || r.completed_at)`
    : db.literal("NULL");
  const assessment = goals
    ? db`(SELECT CASE
    WHEN json_array_length(gp.value,'$.execution.invalidated')>0 THEN 'Evidence stale'
    WHEN json_extract(gp.value,'$.dispatchState')='needs_attention' AND json_extract(gp.value,'$.execution.evidence')='failed' THEN 'Check failed'
    WHEN json_extract(gp.value,'$.dispatchState')='completed' AND json_extract(gp.value,'$.execution.evidence')='reviewed' THEN 'Verified'
    ELSE NULL END FROM goals g, json_each(g.portions) gp
    WHERE json_extract(gp.value,'$.startedTaskId')=b.task_id AND json_extract(gp.value,'$.lastRunId')=r.run_id
    AND json_extract(gp.value,'$.agentId')=b.agent_id LIMIT 1)`
    : db.literal("NULL");
  const recipe =
    feedback && lessons
      ? db`(SELECT recipe FROM mac_run_lessons l WHERE l.task_run=b.id AND l.runtime=r.run_id
       AND l.revision='oi2|' || r.run_id || '|' || r.status || '|' || r.completed_at)`
      : db.literal("NULL");
  const context = feedback || details ? db.literal("b.skill_context") : db.literal("NULL");
  const otherProject = feedback || details
    ? db.literal(
        "EXISTS(SELECT 1 FROM task_runs prev WHERE prev.task_id=b.task_id AND prev.project_id<>b.project_id)",
      )
    : db.literal("0");
  const detailsSql = details
    ? db.literal(`
    CASE WHEN count(*)=count(tokens) THEN json_group_array(json_object(
    'model',model,'reported',reported,'other',json_extract(usage_json,'$.otherUsage'),'input',json_extract(usage_json,'$.inputTokens'),'output',json_extract(usage_json,'$.outputTokens'),
    'read',coalesce(json_extract(usage_json,'$.cachedInputTokens'),0),'write',coalesce(json_extract(usage_json,'$.cacheCreationTokens'),0))) END`)
    : db.literal("NULL");
  const footer = details
    ? db.literal(`(SELECT substr(json_extract(i.payload_json,'$.text'),-1500)
    FROM orchestration_v2_projection_turn_items i WHERE i.run_id=r.run_id AND i.type='assistant_message' AND i.status='completed'
    AND coalesce(json_extract(i.payload_json,'$.phase'),'final_answer')='final_answer' ORDER BY i.ordinal DESC LIMIT 1)`)
    : db.literal("NULL");
  const limited = details
    ? db.literal(`EXISTS(SELECT 1 FROM chain c JOIN orchestration_v2_projection_runs v ON v.run_id=c.run_id
    WHERE c.pos=b.pos AND json_extract(v.payload_json,'$.usageLimitContinuationOfRunId') IS NOT NULL)`)
    : db.literal("0");
  const earlier = details ? db.literal(`
      UNION
      SELECT b.pos,x.thread_id,v.run_id,v.ordinal
      FROM latest b JOIN task_runs x ON x.task_id=b.task_id AND x.project_id=b.project_id AND x.rowid<>b.pos
      LEFT JOIN orchestration_v2_projection_runs v ON v.thread_id=x.thread_id AND v.requested_at>=x.started_at
        AND NOT EXISTS(SELECT 1 FROM task_runs n WHERE n.thread_id=x.thread_id
          AND (n.started_at,n.rowid)>(x.started_at,x.rowid) AND n.started_at<=v.requested_at)
      `) : db.literal("");
  const rows = yield* db<Sample>`
    WITH RECURSIVE latest AS (
      SELECT tr.*,tr.rowid AS pos FROM task_runs tr
      JOIN orchestration_v2_projection_threads t ON t.thread_id=tr.thread_id AND t.project_id=tr.project_id
      JOIN projection_projects p ON p.project_id=t.project_id
      WHERE tr.agent_id IS NOT NULL AND (${discovery?1:0}=0 OR tr.id NOT LIKE 'workflow-step:%') AND tr.started_at>=${since} AND tr.started_at<=${until}
        AND (${project} IS NULL OR tr.project_id=${project})
        AND p.archived_at IS NULL AND p.deleted_at IS NULL AND t.archived_at IS NULL AND t.deleted_at IS NULL
        AND json_extract(t.payload_json,'$.guestShare') IS NULL
        AND NOT EXISTS(SELECT 1 FROM task_runs newer WHERE newer.task_id=tr.task_id
          AND (newer.started_at,newer.rowid)>(tr.started_at,tr.rowid))
      ORDER BY tr.started_at DESC,tr.rowid DESC LIMIT ${reportDays?5000:500}
    ), chain(pos,thread_id,run_id,ordinal) AS (
      SELECT b.pos,b.thread_id,r.run_id,r.ordinal FROM latest b JOIN orchestration_v2_projection_runs r
      ON r.run_id=(SELECT v.run_id FROM orchestration_v2_projection_runs v
        WHERE v.thread_id=b.thread_id AND v.requested_at>=b.started_at
          AND (b.initial_message_id IS NULL OR json_extract(v.payload_json,'$.userMessageId')=b.initial_message_id)
          AND NOT EXISTS(SELECT 1 FROM task_runs n WHERE n.thread_id=b.thread_id
            AND (n.started_at,n.rowid)>(b.started_at,b.pos) AND n.started_at<=v.requested_at)
        ORDER BY v.ordinal LIMIT 1)
      UNION
      SELECT c.pos,c.thread_id,v.run_id,v.ordinal FROM chain c JOIN orchestration_v2_projection_runs v
        ON v.thread_id=c.thread_id AND v.ordinal>c.ordinal AND
        (json_extract(v.payload_json,'$.restartContinuationOfRunId')=c.run_id OR
         json_extract(v.payload_json,'$.usageLimitContinuationOfRunId')=c.run_id)
    ), billed AS (
      SELECT pos,thread_id,run_id,ordinal FROM chain ${earlier}
    ), turns AS (
      SELECT c.pos,a.attempt_id,pt.provider_turn_id,pt.started_at,
        json_extract(pt.payload_json,'$.reportedCostUsd') reported,
        ${details ? db.literal("json_extract(pt.payload_json,'$.turnTokenUsage')") : db.literal("NULL")} AS usage_json,
        json_extract(pt.payload_json,'$.model') AS model,
        CASE WHEN json_extract(pt.payload_json,'$.turnTokenUsage.usageStatus')='complete'
          AND json_extract(pt.payload_json,'$.turnTokenUsage.usageScope')='main_agent'
          AND json_extract(pt.payload_json,'$.turnTokenUsage.localCommand') IS NOT 1
          THEN json_extract(pt.payload_json,'$.turnTokenUsage.inputTokens')+
            json_extract(pt.payload_json,'$.turnTokenUsage.outputTokens')+
            coalesce(json_extract(pt.payload_json,'$.turnTokenUsage.otherUsage.inputTokens'),0)+
            coalesce(json_extract(pt.payload_json,'$.turnTokenUsage.otherUsage.outputTokens'),0) END AS tokens
      FROM billed c LEFT JOIN orchestration_v2_projection_run_attempts a ON a.run_id=c.run_id AND a.thread_id=c.thread_id
      LEFT JOIN orchestration_v2_projection_provider_turns pt ON pt.run_attempt_id=a.attempt_id AND pt.thread_id=c.thread_id
    ), usage AS (
      SELECT pos,COUNT(DISTINCT attempt_id) AS attempts, ${detailsSql} AS usage_detail,
        CASE WHEN count(*)=count(tokens) THEN sum(tokens) END AS tokens FROM turns GROUP BY pos
    )
    SELECT b.task_id,b.task_title,b.agent_id,r.status,r.provider,
      u.usage_detail,${footer} AS footer,${limited} AS limited,
      b.project_id,b.started_at,r.completed_at,${recipe} AS recipe,${context} AS skill_context,
      b.revises_run_id IS NOT NULL AS hasRevision,
      ${otherProject} AS previousProject,
      coalesce(r.provider_instance_id,json_extract(r.payload_json,'$.modelSelection.instanceId')) AS instance,
      json_extract(r.payload_json,'$.modelSelection.model') AS requested,coalesce(${assessment},${verdict}) AS verdict,
      COALESCE((SELECT model FROM turns v WHERE v.pos=b.pos AND model IS NOT NULL ORDER BY started_at DESC LIMIT 1),
        json_extract(r.payload_json,'$.modelSelection.model')) AS model,
      u.tokens,(julianday(r.completed_at)-julianday(b.started_at))*86400000 AS duration,
      (coalesce(u.attempts,1)>1 OR b.revises_run_id IS NOT NULL OR
        EXISTS(SELECT 1 FROM task_runs prior WHERE prior.task_id=b.task_id AND prior.rowid<>b.pos)
        OR (SELECT count(*) FROM chain c WHERE c.pos=b.pos)>1) AS retries,
      EXISTS(SELECT 1 FROM task_runs x WHERE x.task_id=b.task_id AND x.agent_id=b.agent_id
        AND x.revises_run_id IS NOT NULL AND x.id NOT LIKE 'task-run-recovery:%') AS revised,
      EXISTS(SELECT 1 FROM chain c JOIN orchestration_v2_projection_turn_items i ON i.run_id=c.run_id
        WHERE c.pos=b.pos AND i.type='user_input_request' AND i.status='completed') AS answers,
      (SELECT json_extract(i.payload_json,'$.failure.class') FROM orchestration_v2_projection_turn_items i
        WHERE i.run_id=r.run_id AND i.type='error' AND i.status='failed' ORDER BY i.ordinal DESC LIMIT 1) AS problem
    FROM latest b JOIN orchestration_v2_projection_runs r ON r.run_id=(
      SELECT c.run_id FROM chain c WHERE c.pos=b.pos ORDER BY c.ordinal DESC LIMIT 1)
    LEFT JOIN usage u ON u.pos=b.pos
    WHERE r.status IN ('completed','failed') AND r.completed_at IS NOT NULL AND r.completed_at<=${until} ORDER BY r.completed_at DESC,b.pos DESC`;
  return evaluate(home, rows, feedback, details, project !== null, discovery);
});

export const projectOutcomes = (db: SqlClient.SqlClient, project: string) =>
  agentOutcomes(db, project).pipe(
    Effect.timeout("700 millis"),
    Effect.catchCause(() => Effect.succeed([] as AgentOutcome[])),
  );

type Candidate = { busy: boolean; id: string; name: string; score: number; model?: string | null };
export function rankByPerformance(
  matches: Candidate[],
  rows: readonly AgentOutcome[],
  text: string,
  model?: string,
) {
  const kind = category(text.slice(0, 12000));
  const strongest = Math.max(0, ...matches.map((m) => m.score));
  const relevant = rows.filter((r) => r.category === kind && r.outcome !== "provider");
  const reference = summarizePerformance(relevant);
  return matches
    .map((match) => {
      const own = rows.filter((r) => r.agent === match.id && r.outcome !== "provider");
      const similar = own.filter((r) => r.category === kind);
      const preferred = match.model?.trim() || model;
      const sameModel = preferred ? similar.filter((r) => r.model.endsWith(" · " + preferred)) : [];
      const sample = sameModel.length >= 3 ? sameModel : similar.length >= 3 ? similar : own;
      const stats = summarizePerformance(sample);
      const base = { id: match.id, name: match.name, score: match.score * (match.busy ? 0.96 : 1) };
      if (stats.scored < 3 || match.score < strongest * 0.75)
        return { ...base, reason: "Role and skills match" };
      const n = stats.scored;
      const success = (stats.completed - stats.failed) / n;
      const first = (2 * stats.first - n) / n;
      const quality = (stats.verified + stats.accepted) / (2 * n);
      const rating =
        stats.rating === null ? 0 : ((stats.rating - 3) / 2) * Math.min(1, stats.rated / 4);
      const repeats = stats.repeated.reduce((sum, [, count]) => sum + count - 1, 0) / n;
      const speed =
        sample !== own &&
        stats.timed >= 3 &&
        reference.timed >= 6 &&
        stats.durationMs &&
        reference.durationMs
          ? Math.max(-1, Math.min(1, 1 - stats.durationMs / reference.durationMs))
          : 0;
      const approvedUsage = (rows: readonly AgentOutcome[]) =>
        summarizePerformance(
          rows.filter((r) => r.outcome === "completed" && (r.accepted || r.verified)),
        );
      const measured = approvedUsage(sample);
      const comparison = approvedUsage(relevant.filter((r) => r.model.endsWith(" · " + preferred)));
      const efficiency =
        sample === sameModel &&
        measured.metered >= 3 &&
        comparison.metered >= 6 &&
        measured.tokens &&
        comparison.tokens
          ? Math.max(-1, Math.min(1, 1 - measured.tokens / comparison.tokens))
          : 0;
      const signal =
        0.33 * success +
        0.2 * first +
        0.18 * quality +
        0.03 * efficiency +
        0.1 * rating +
        0.06 * speed -
        (0.1 * stats.assisted) / n -
        0.15 * repeats;
      const confidence = (n / (n + 5)) * (sample === own ? 0.55 : 1);
      const families = new Set(similar.flatMap((r) => (r.family ? [r.family] : [])));
      const weaknesses = new Map<string, Set<string>>();
      for (const r of similar) {
        if (!r.family || !r.issue) continue;
        const roots = weaknesses.get(r.issue) ?? new Set<string>();
        roots.add(r.family);
        weaknesses.set(r.issue, roots);
      }
      const weakness = [...weaknesses].find(
        ([, roots]) => roots.size >= 3 && roots.size >= families.size / 3,
      );
      const pressure =
        match.busy &&
        families.size >= 4 &&
        matches.some((m) => !m.busy && m.score >= match.score * 0.95);
      const adjustment = Math.max(
        -0.18,
        Math.min(0.18, 0.26 * signal * confidence - (weakness ? 0.06 : 0) - (pressure ? 0.04 : 0)),
      );
      const scope =
        sample === own ? "project" : sample === sameModel ? kind + " on this model" : kind;
      const reason =
        "Role and skills · " +
        stats.first +
        "/" +
        n +
        " first pass · " +
        scope +
        " · " +
        stats.verified +
        " verified" +
        (weakness ? " · Repeated issue · " + weakness[0] : "") +
        (pressure ? " · Busy with a close alternative" : "");
      return { ...base, score: base.score * (1 + adjustment), reason };
    })
    .sort((a, b) => b.score - a.score);
}

export function previousAutomaticAgent(key: string) {
  const home = process.env.ORBIT_HOME;
  if (!home) return null;
  try {
    const db = new DatabaseSync(join(home, "orbit.sqlite"), { readOnly: true });
    try {
      const row = db
        .prepare("SELECT source_agent_id FROM agent_assignment_receipts WHERE assignment_key=?")
        .get(key);
      return typeof row?.source_agent_id === "string" ? row.source_agent_id : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export const recordRoute = Effect.fn("agents.recordRoute")(function* (
  db: SqlClient.SqlClient,
  task: string,
  agent: string,
  reason: string,
) {
  yield* db`CREATE TABLE IF NOT EXISTS mac_agent_routing(task TEXT PRIMARY KEY, agent TEXT NOT NULL, reason TEXT NOT NULL)`;
  yield* db`INSERT OR IGNORE INTO mac_agent_routing VALUES(${task},${agent},${reason})`;
});
