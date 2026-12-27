// @effect-diagnostics nodeBuiltinImport:off -- Read-only SQLite and stable content fingerprints for chat recall.
import * as DateTime from "effect/DateTime";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { consolidate, fold, marker, signal, temporary, type Choice } from "./memorySignals.ts";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { desktopRouting } from "../agents/SpecialistRouting.ts";
import { AuthOrchestrationOperateScope } from "@orbit/contracts";
import { authenticateRawRouteWithScope } from "../http.ts";
import {
  indexedMessageCondition,
  messageSearchText,
} from "../orchestration-v2/messageSearchIndex.ts";
import { unsafe } from "./recallPrivacy.ts";

type Db = SqlClient.SqlClient;
type Policy = { enabled: number; facts: number; team: number; revision: number };
type Entry = {
  id: string;
  thread: string;
  title: string;
  date: string;
  version: string;
  body: string;
  role: string;
  provider: string;
  status: string;
};

export type Evidence = {
  id: string;
  title: string;
  text: string;
  method: string;
  kind: "chat" | "decision" | "fact" | "goal" | "conflict";
  thread?: string;
  message?: string;
  date?: string;
  version?: string;
};

export const sensitive = (value: string) =>
  temporary.test(value) ||
  unsafe.test(value) ||
  /\b(?:do not remember|don't remember|off the record|keep (?:this|it) private|private chat|do not store|do not save|password is|token is|api key is)\b/i.test(
    value,
  );
export const initialize = Effect.fn("continuity.initialize")(function* (db: Db) {
  yield* db`CREATE TABLE IF NOT EXISTS mac_continuity(
    project TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, facts INTEGER NOT NULL DEFAULT 0,
    team INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0)`;
  yield* db`CREATE TABLE IF NOT EXISTS mac_continuity_exclusions(
    project TEXT NOT NULL, thread TEXT NOT NULL, PRIMARY KEY(project,thread))`;
  yield* db`CREATE TABLE IF NOT EXISTS mac_memory_reviews(
    project TEXT NOT NULL,topic TEXT NOT NULL,fingerprint TEXT NOT NULL,verified INTEGER NOT NULL, PRIMARY KEY(project,topic))`;
  yield* db`CREATE TABLE IF NOT EXISTS mac_continuity_choices(
    project TEXT NOT NULL, topic TEXT NOT NULL, fingerprint TEXT NOT NULL,
    selected TEXT NOT NULL, shared INTEGER NOT NULL, PRIMARY KEY(project,topic))`;
});
const defaults: Policy = { enabled: 0, facts: 0, team: 0, revision: 0 };
export const visible = (db: Db, team = false) => db`
  t.archived_at IS NULL AND t.deleted_at IS NULL
  AND json_extract(t.payload_json,'$.guestShare') IS NULL
  AND (json_extract(t.payload_json,'$.lineage.relationshipToParent') IS NULL OR (${team ? 1 : 0}=1 AND json_extract(t.payload_json,'$.lineage.relationshipToParent')='subagent'))
  AND json_extract(t.payload_json,'$.lineage.sideChat') IS NOT 1
  AND json_extract(t.payload_json,'$.historyOrigin') IS NULL
  AND json_extract(t.payload_json,'$.delegatedFrom') IS NULL
  AND NOT EXISTS (SELECT 1 FROM mac_continuity_exclusions x WHERE x.thread=t.thread_id AND x.project=t.project_id)`;
export const owner = (db: Db) => db`
  json_extract(t.payload_json,'$.createdBy')='user' AND json_extract(t.payload_json,'$.creationSource')='web'
  AND NOT EXISTS (SELECT 1 FROM task_runs tr WHERE tr.thread_id=t.thread_id)`;

export const projectSources = Effect.fn("memory.sources")(function* (db: Db, thread: string) {
  yield* initialize(db);
  const rows = yield* db<{
    id: string;
  }>`SELECT t.thread_id id FROM orchestration_v2_projection_threads t
    JOIN projection_projects p ON p.project_id=t.project_id AND p.archived_at IS NULL AND p.deleted_at IS NULL
    WHERE t.project_id=(SELECT project_id FROM orchestration_v2_projection_threads WHERE thread_id=${thread})
    AND ${visible(db)} AND ${owner(db)}`;
  const set = new Set(rows.map((row) => row.id));
  return set.has(thread) ? set : new Set<string>();
});

const messages = Effect.fn("continuity.messages")(function* (
  db: Db,
  project: string,
  input: {
    match?: string;
    decisions?: boolean;
    suggestions?: boolean;
    exclude?: string;
    after?: string;
    before?: string;
    thread?: string;
    limit: number;
  },
) {
  const search = input.match
    ? db`AND messages.rowid IN (
    SELECT rowid FROM orchestration_v2_message_search WHERE orchestration_v2_message_search MATCH ${input.match})`
    : db``;
  const rows = yield* db<Entry & { prompt: string | null }>`
    SELECT messages.message_id AS id,t.thread_id AS thread,t.title,messages.created_at AS date,
      messages.updated_at AS version,messages.role,r.provider,r.status,${messageSearchText(db)} AS body,
      CASE WHEN messages.role='assistant' THEN (SELECT json_extract(q.payload_json,'$.text')
        FROM orchestration_v2_projection_messages q WHERE q.message_id=json_extract(r.payload_json,'$.userMessageId') AND q.thread_id=t.thread_id) END prompt
    FROM orchestration_v2_projection_messages messages
    JOIN orchestration_v2_projection_threads t ON t.thread_id=messages.thread_id
    JOIN orchestration_v2_projection_runs r ON messages.run_id=r.run_id AND r.thread_id=t.thread_id
    WHERE t.project_id=${project} AND ${visible(db)} AND ${owner(db)}
    AND ${indexedMessageCondition(db)} ${search}
    AND t.thread_id<>${input.exclude ?? ""}
    AND (${input.thread ?? null} IS NULL OR t.thread_id=${input.thread ?? null})
    AND messages.created_at>=${input.after ?? ""} AND messages.created_at<${input.before ?? "9999"}
    AND json_extract(messages.payload_json,'$.senderThreadId') IS NULL
    AND json_extract(messages.payload_json,'$.notification') IS NULL
    AND json_extract(messages.payload_json,'$.scheduledTaskId') IS NULL
    AND json_extract(messages.payload_json,'$.delegatedCompletion') IS NULL
    AND ((messages.role='user' AND json_extract(messages.payload_json,'$.creationSource')='web'
         AND (${input.decisions ? 1 : 0}=0 OR lower(ltrim(${messageSearchText(db)})) GLOB 'decision*'
         OR lower(ltrim(${messageSearchText(db)})) GLOB 'architecture decision*'
         OR lower(ltrim(${messageSearchText(db)})) GLOB 'architectural decision*'
         OR lower(ltrim(${messageSearchText(db)})) GLOB 'adr:*'
         OR lower(ltrim(${messageSearchText(db)})) GLOB 'adr *'
         OR lower(ltrim(${messageSearchText(db)})) GLOB 'constraint*'
         OR lower(ltrim(${messageSearchText(db)})) GLOB 'next step*'
         OR lower(ltrim(${messageSearchText(db)})) GLOB 'goal*'
         OR lower(ltrim(${messageSearchText(db)})) GLOB 'preference*'
         OR lower(ltrim(${messageSearchText(db)})) GLOB 'agent memory*'))
       OR (${input.decisions || input.suggestions ? 1 : 0}=0 AND messages.role='assistant' AND r.status='completed'
         AND messages.message_id=(SELECT json_extract(a.payload_json,'$.messageId')
           FROM orchestration_v2_projection_turn_items a WHERE a.run_id=r.run_id
           AND a.type='assistant_message' AND a.status='completed'
           AND coalesce(json_extract(a.payload_json,'$.phase'),'final_answer')='final_answer'
           ORDER BY a.ordinal DESC LIMIT 1)))
    ORDER BY messages.created_at DESC,messages.message_id DESC LIMIT ${input.limit}`;
  return rows
    .filter(
      (row) =>
        (!row.prompt || (!sensitive(row.prompt) && !signal(row.prompt))) &&
        row.body?.trim() &&
        !sensitive(row.title + "\n" + row.body) &&
        !row.body.trimStart().startsWith("/"),
    )
    .map(({ prompt: _, ...row }) => row);
});

export const decisions = Effect.fn("continuity.decisions")(function* (db: Db, project: string) {
  const entries = yield* messages(db, project, {
    match: '"decision" OR "adr" OR "constraint" OR "next step" OR "goal" OR "preference" OR "agent memory"',
    decisions: true,
    limit: -1,
  });
  const suggestions = yield* messages(db, project, {
    match:
      '"prefer" OR "like" OR "dislike" OR "no longer" OR "always" OR "never" OR "keep existing" OR "preserve existing" OR "the existing"',
    suggestions: true,
    limit: 120,
  });
  const choices = yield* db<Choice>`SELECT c.*,r.verified FROM mac_continuity_choices c
    LEFT JOIN mac_memory_reviews r ON r.project=c.project AND r.topic=c.topic AND r.fingerprint=c.fingerprint
    WHERE c.project=${project}`;
  return consolidate(
    [...entries, ...suggestions.filter((e) => !marker.test(e.body.trim()))],
    choices,
    yield* Clock.currentTimeMillis,
  );
});

const decisionUsage=Effect.fn("continuity.usage")(function*(db:Db,project:string){
  const [table]=yield* db`SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_recall_receipts'`;
  const counts=new Map<string,{supplied:number;cited:number}>();
  if(!table)return counts;
  const since=DateTime.formatIso(DateTime.makeUnsafe((yield* Clock.currentTimeMillis)-30*86400000));
  const rows=yield* db<{id:string;version:string;supplied:number;cited:number}>`
   WITH recent AS MATERIALIZED (
    SELECT c.sources,(SELECT json_extract(i.payload_json,'$.text') FROM orchestration_v2_projection_turn_items i
       WHERE i.run_id=r.run_id AND i.thread_id=r.thread_id AND i.type='assistant_message' AND i.status='completed'
       AND coalesce(json_extract(i.payload_json,'$.phase'),'final_answer')='final_answer' ORDER BY i.ordinal DESC LIMIT 1) answer
    FROM chat_recall_receipts c JOIN orchestration_v2_projection_runs r ON r.run_id=c.run_id AND r.thread_id=c.thread_id
    JOIN orchestration_v2_projection_threads t ON t.thread_id=c.thread_id
    WHERE t.project_id=${project} AND ${visible(db)} AND ${owner(db)} AND c.supplied>0 AND r.status='completed'
    AND r.completed_at>=${since} ORDER BY r.completed_at DESC LIMIT 200)
   SELECT json_extract(j.value,'$.id') id,json_extract(j.value,'$.version') version,count(*) supplied,
    sum(instr(answer,'['||json_extract(j.value,'$.marker')||']')>0) cited
   FROM recent,json_each(recent.sources) j WHERE answer IS NOT NULL AND json_extract(j.value,'$.selected')=1
    AND json_extract(j.value,'$.kind')='decision' GROUP BY 1,2`;
  for(const r of rows) counts.set(r.id+"|"+r.version,{supplied:r.supplied,cited:r.cited});
  return counts;
});
export const memoryReview=Effect.fn("continuity.review")(function*(db:Db){
  yield* initialize(db);
  const projects=yield* db<{project:string}>`SELECT c.project FROM mac_continuity c JOIN projection_projects p ON p.project_id=c.project
   WHERE c.enabled=1 AND p.archived_at IS NULL AND p.deleted_at IS NULL ORDER BY c.rowid DESC LIMIT 8`;
  return yield* Effect.forEach(projects,({project})=>Effect.gen(function*(){
    const usage=yield* decisionUsage(db,project);
    const report={project,cited:0,supplied:0,unused:0,stale:0,conflicts:0,superseded:0,merged:0};
    for(const g of yield* decisions(db,project)){
      if(g.hidden)continue;
      if(g.conflict)report.conflicts++;
      if(g.stale)report.stale++;
      for(const e of g.entries){
        report.merged+=e.occurrences-1;
        if(!g.selected)continue;
        if(e.id!==g.selected){report.superseded++;continue}
        const h=usage.get("message:"+e.id+"|"+e.version);
        if(!h)continue;
        report.cited+=h.cited;
        report.supplied+=h.supplied;
        if(h.supplied>=4&&h.cited===0)report.unused++;
      }
    }
    return report;
  }));
});

export const briefingDecisions = Effect.fn("continuity.briefing")(function* (
  db: Db,
  project: string,
  team: boolean,
) {
  const [access] =
    yield* db`SELECT project FROM mac_continuity WHERE enabled=1 AND project=${project}`;
  if (!access) return [];
  yield* initialize(db);
  const rows = yield* decisions(db, project);
  return rows.flatMap((group) => {
    if (
      group.agent ||
      group.kind === "preference" ||
      !group.selected ||
      group.hidden ||
      group.conflict ||
      (team && !group.shared)
    )
      return [];
    const chosen = group.entries.find((row) => row.id === group.selected);
    if (!chosen) return [];
    const match = marker.exec(chosen.body.trim());
    if (!match) return [];
    return [
      {
        thread: chosen.thread,
        date: chosen.date,
        title: chosen.title,
        id: chosen.id,
        version: chosen.version,
        kind: group.kind,
        text: match[3]!,
        field: match[2] ?? "",
      },
    ];
  });
});

const request = Schema.Struct({
  project: Schema.String,
  thread: Schema.optionalKey(Schema.String),
  revision: Schema.optionalKey(Schema.Int),
  change: Schema.optionalKey(
    Schema.Struct({
      key: Schema.Literals(["enabled", "facts", "team", "excluded"]),
      value: Schema.Boolean,
    }),
  ),
  choice: Schema.optionalKey(
    Schema.Struct({
      topic: Schema.String,
      fingerprint: Schema.String,
      selected: Schema.String,
      shared: Schema.Boolean,
    }),
  ),
});
export const continuityRoute = HttpRouter.add(
  "POST",
  "/api/rag/continuity",
  Effect.andThen(
    authenticateRawRouteWithScope(AuthOrchestrationOperateScope, true),
    Effect.gen(function* () {
      if (!desktopRouting) return HttpServerResponse.empty({ status: 404 });
      const db = yield* SqlClient.SqlClient;
      const { project, thread, change, choice, revision } =
        yield* HttpServerRequest.schemaBodyJson(request);
      yield* initialize(db);
      return yield* db.withTransaction(
        Effect.gen(function* () {
          const [active] =
            yield* db`SELECT 1 FROM projection_projects WHERE project_id=${project} AND archived_at IS NULL AND deleted_at IS NULL`;
          if (!active) return HttpServerResponse.empty({ status: 404 });
          const [saved] = yield* db<Policy>`SELECT * FROM mac_continuity WHERE project=${project}`;
          let policy = saved ?? defaults;
          const [chat] = thread
            ? yield* db`SELECT 1 FROM orchestration_v2_projection_threads t WHERE t.project_id=${project} AND t.thread_id=${thread}
        AND t.deleted_at IS NULL AND t.archived_at IS NULL AND ${owner(db)}`
            : [];
          if (change || choice) {
            if (revision !== policy.revision || (choice && change))
              return HttpServerResponse.empty({ status: 409 });
            if (change?.key === "excluded") {
              if (!thread || !chat) return HttpServerResponse.empty({ status: 409 });
              if (change.value)
                yield* db`INSERT OR IGNORE INTO mac_continuity_exclusions VALUES(${project},${thread})`;
              else
                yield* db`DELETE FROM mac_continuity_exclusions WHERE project=${project} AND thread=${thread}`;
            } else if (change) policy = { ...policy, [change.key]: Number(change.value) };
            if (choice) {
              const group = (yield* decisions(db, project)).find((g) => g.topic === choice.topic);
              if (
                !policy.enabled ||
                !group ||
                group.fingerprint !== choice.fingerprint ||
                (choice.selected &&
                  !group.entries.some((e) => e.id === choice.selected && e.body.length <= 900)) ||
                (choice.shared && (!policy.team || !choice.selected || group.kind === "preference"))
              )
                return HttpServerResponse.empty({ status: 409 });
              const now = yield* Clock.currentTimeMillis;
              yield* db`INSERT OR REPLACE INTO mac_memory_reviews VALUES(${project},${choice.topic},${choice.fingerprint},${now})`;
              yield* db`INSERT OR REPLACE INTO mac_continuity_choices VALUES(${project},${choice.topic},${choice.fingerprint},${choice.selected},${Number(choice.shared)})`;
            }
            policy = {
              ...policy,
              ...(!policy.enabled ? { team: 0, facts: 0 } : {}),
              revision: policy.revision + 1,
            };
            yield* db`INSERT OR REPLACE INTO mac_continuity VALUES(${project},${policy.enabled},${policy.facts},${policy.team},${policy.revision})`;
            if (!policy.team || !policy.enabled)
              yield* db`UPDATE mac_continuity_choices SET shared=0 WHERE project=${project}`;
          }
          const [excluded] =
            yield* db`SELECT 1 FROM mac_continuity_exclusions WHERE project=${project} AND thread=${thread ?? ""}`;
          const groups = policy.enabled ? yield* decisions(db, project) : [];
          return HttpServerResponse.jsonUnsafe(
            {
              ...policy,
              chat: !!chat,
              excluded: !!excluded,
              work: policy.enabled ? yield* projectWork(db, project) : [],
              groups: groups.map((g) => ({
                ...g,
                entries: g.entries.map((e) => ({
                  ...e,
                  tooLong: e.body.length > 900,
                  body: e.body.slice(0, 900),
                })),
              })),
            },
            { headers: { "cache-control": "no-store" } },
          );
        }),
      );
    }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 }))),
  ),
);

export const eligibleGoals = Effect.fn("continuity.team")(function* (
  db: Db,
  project: string,
  thread: string,
  team: boolean,
) {
  return yield* db<{
    id: string;
    manager: string;
    starter: string | null;
    portions: string;
    title: string;
    updated: string;
    task: string | null;
  }>`
    SELECT g.goal_task_id AS id,g.manager_thread_id AS manager,g.starter_thread_id AS starter,
      g.portions,g.updated_at AS updated,coalesce(m.task_title,'Team goal') AS title,r.task_id AS task
    FROM goals g JOIN orchestration_v2_projection_threads t ON t.thread_id=g.manager_thread_id
    JOIN task_runs m ON m.thread_id=t.thread_id AND m.task_id=g.goal_task_id AND m.agent_id=g.manager_agent_id AND m.project_id=t.project_id
    LEFT JOIN task_runs r ON r.thread_id=${thread} AND r.project_id=t.project_id
    WHERE g.status='approved' AND t.project_id=${project} AND t.archived_at IS NULL AND t.deleted_at IS NULL
    AND json_extract(t.payload_json,'$.guestShare') IS NULL
    AND (g.starter_thread_id IS NULL OR EXISTS(
      SELECT 1 FROM orchestration_v2_projection_threads t WHERE t.project_id=${project}
      AND t.thread_id=g.starter_thread_id AND ${visible(db)} AND ${owner(db)}))
    AND ((${team ? 1 : 0}=0 AND g.starter_thread_id IS NOT NULL)
      OR (${team ? 1 : 0}=1 AND (m.thread_id=${thread} OR
        ((r.origin_thread_id=g.manager_thread_id OR (r.origin_thread_id IS NULL AND r.initial_message_id IS NULL
        AND EXISTS (SELECT 1 FROM orchestration_v2_projection_threads child WHERE child.thread_id=r.thread_id
          AND json_extract(child.payload_json,'$.lineage.relationshipToParent')='subagent'
          AND json_extract(child.payload_json,'$.lineage.parentThreadId')=g.manager_thread_id))) AND EXISTS(
          SELECT 1 FROM json_each(g.portions) p WHERE json_extract(p.value,'$.approved')=1
          AND json_extract(p.value,'$.agentId')=r.agent_id AND json_extract(p.value,'$.startedTaskId')=r.task_id
          AND json_extract(p.value,'$.dispatchState') IN ('running','queued'))))))
    ORDER BY g.updated_at DESC LIMIT 12`;
});
export const assignmentEvidence = Effect.fn("continuity.assignments")(function* (portions: string) {
  const parts = (yield* Schema.decodeEffect(
    Schema.fromJsonString(
      Schema.Array(
        Schema.Struct({
          agentName: Schema.optionalKey(Schema.NullOr(Schema.String)),
          agentId: Schema.optionalKey(Schema.NullOr(Schema.String)),
          execution: Schema.optionalKey(
            Schema.Struct({
              evidence: Schema.optionalKey(Schema.String),
              paused: Schema.optionalKey(Schema.Boolean),
              invalidated:Schema.optionalKey(Schema.Array(Schema.Unknown)),
            }),
          ),
          title: Schema.String,
          approved: Schema.optionalKey(Schema.Boolean),
          outputs: Schema.optionalKey(Schema.Array(Schema.String)),
          startedTaskId: Schema.optionalKey(Schema.NullOr(Schema.String)),
          notified: Schema.optionalKey(Schema.Boolean),
          dispatchState: Schema.optionalKey(Schema.NullOr(Schema.String)),
          result: Schema.optionalKey(Schema.NullOr(Schema.String)),
        }),
      ),
    ),
  )(portions).pipe(Effect.orElseSucceed(() => []))).filter((p) => p.approved);
  const complete = parts.filter(
    (p) => p.notified && p.dispatchState === "completed" && p.result?.trim(),
  );
  const verifiedReport = (p: (typeof complete)[number]) =>
    !p.execution?.invalidated?.length && (p.execution?.evidence === "checked" || p.execution?.evidence === "reviewed");
  return { parts, complete, verifiedReport };
});

export const projectWork = Effect.fn("continuity.work")(function* (db: Db, project: string) {
  const goals = yield* eligibleGoals(db, project, "", false);
  return yield* Effect.forEach(
    goals.filter((g) => !sensitive(g.title)),
    (g) =>
      Effect.gen(function* () {
        const { parts, complete, verifiedReport } = yield* assignmentEvidence(g.portions);
        const members = new Map<
          string,
          { id: string; name: string; returned: number; checked: number; total: number }
        >();
        const finished = new Set(complete);
        for (const p of parts) {
          if (!p.agentId || sensitive(p.agentId + " " + (p.agentName ?? ""))) continue;
          const agent = members.get(p.agentId) ?? {
            id: p.agentId,
            name: p.agentName || p.agentId,
            returned: 0,
            checked: 0,
            total: 0,
          };
          agent.total++;
          if (finished.has(p)) {
            agent.returned++;
            if (verifiedReport(p)) agent.checked++;
          }
          members.set(p.agentId, agent);
        }
        return {
          id: g.id,
          title: clip(g.title, [], 100),
          thread: g.manager,
          updated: g.updated,
          returned: complete.length,
          total: parts.length,
          checked: complete.filter(verifiedReport).length,
          review: parts.filter((p) => p.dispatchState === "needs_attention" && !p.execution?.paused)
            .length,
          agents: [...members.values()],
        };
      }),
  );
});

const stop = new Set(
  "let left again please between did has had like all our default earlier prior now want everything doing been ago while know much any started get take place latest day show tell something still remaining incomplete unfinished for the for from and that this are can have was what now with but how could would should about your you our want just these those where left off last time week month before today yesterday continue resume next take pick please lets project work again previous chat conversation finish carry done stop stopped working use follow decisions decided already remember previously earlier previously agreed upon".split(
    " ",
  ),
);
export function keywords(value: string) {
  return [
    ...new Set((fold(value).match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((t) => !stop.has(t))),
  ].slice(0, 12);
}
function score(terms: string[], body: string) {
  const text = fold(body);
  return terms.filter((t) => text.includes(t)).length;
}
function clip(value: string, terms: string[], size = 440) {
  const text = value.trim().replace(/\s+/g, " ");
  if (text.length <= size) return text;
  const offsets = terms.map((t) => text.toLowerCase().indexOf(t)).filter((i) => i >= 0);
  const start = Math.max(
    0,
    Math.min(offsets.length ? Math.min(...offsets) - 100 : 0, text.length - size),
  );
  return (
    (start ? "…" : "") + text.slice(start, start + size) + (start + size < text.length ? "…" : "")
  );
}
export function facts(home: string, terms: string[]): Evidence[] {
  const store = new DatabaseSync(join(home, "orbit.sqlite"), { readOnly: true });
  try {
    const rows = store
      .prepare(
        "SELECT id,text,updated_at FROM memory_items WHERE kind='fact' AND source_ref IS NULL ORDER BY updated_at DESC LIMIT 400",
      )
      .all() as { id: string; text: string; updated_at: number }[];
    return rows
      .filter((r) => !sensitive(r.text) && score(terms, r.text) > 0)
      .sort((a, b) => score(terms, b.text) - score(terms, a.text))
      .slice(0, 2)
      .map((r) => ({
        kind: "fact",
        id: "fact:" + r.id,
        title: "Kept fact",
        method: "Personal fact matched this request",
        text: clip(r.text, terms, 260),
        date: DateTime.formatIso(DateTime.makeUnsafe(r.updated_at)),
      }));
  } finally {
    store.close();
  }
}
function source(e: Entry, kind: "chat" | "decision", reason: string, text: string): Evidence {
  return {
    kind,
    id: "message:" + e.id,
    thread: e.thread,
    message: e.id,
    version: e.version,
    date: e.date,
    title: clip(e.title, [], 100),
    method: reason + " · " + e.role + " · " + e.provider,
    text,
  };
}
const history = Effect.fn("continuity.history")(function* (
  db: Db,
  project: string,
  thread: string,
  terms: string[],
  resume: boolean,
  query: string,
) {
  const window: { after?: string; before?: string } = {};
  const period = /\b(yesterday|last week|last month)\b/i.exec(query)?.[1]?.toLowerCase();
  if (period) {
    const until = yield* DateTime.nowAsDate;
    until.setHours(0, 0, 0, 0);
    if (period === "last week") until.setDate(until.getDate() - ((until.getDay() + 6) % 7));
    if (period === "last month") until.setDate(1);
    window.before = until.toISOString();
    if (period === "last month") until.setMonth(until.getMonth() - 1);
    else until.setDate(until.getDate() - (period === "last week" ? 7 : 1));
    window.after = until.toISOString();
  }
  const match = terms
    .slice(0, 6)
    .map((t) => '"' + t + '"')
    .join(" OR ");
  const results = match
    ? yield* messages(db, project, { ...window, match, exclude: thread, limit: 48 })
    : [];
  const recent = resume
    ? yield* messages(db, project, { ...window, exclude: thread, limit: 32 })
    : [];
  const ranked = [...new Map([...results, ...recent].map((e) => [e.id, e])).values()]
    .filter((e) => !marker.test(e.body.trim()) && !signal(e.body))
    .map((e) => ({ entry: e, rank: score(terms, e.body) + 2 * score(terms, e.title) }))
    .filter(
      (r) => terms.length === 0 || r.rank >= Math.min(2, terms.length) || (resume && r.rank > 0),
    )
    .sort((a, b) => b.rank - a.rank || b.entry.date.localeCompare(a.entry.date));
  const best = ranked[0]?.entry;
  if (!best) return [];
  const selected: Evidence[] = [];
  if (resume) {
    const latest = yield* messages(db, project, { ...window, thread: best.thread, limit: 10 });
    for (const role of ["user", "assistant"]) {
      const entry = latest.find(
        (e) => e.role === role && !marker.test(e.body.trim()) && !signal(e.body),
      );
      if (entry)
        selected.push(
          source(
            entry,
            "chat",
            "Latest " + role + " message · " + entry.status,
            clip(entry.body, terms, 560),
          ),
        );
    }
  }
  for (const { entry } of ranked) {
    if (selected.length >= 3) break;
    if ((resume && entry.thread !== best.thread) || selected.some((s) => s.message === entry.id))
      continue;
    selected.push(
      source(entry, "chat", "Project match · " + entry.status, clip(entry.body, terms)),
    );
  }
  return selected;
});

export const continuity = Effect.fn("continuity.retrieve")(function* (
  db: Db,
  home: string,
  thread: string,
  run: string,
  text: string,
  team: boolean,
) {
  if (
    !desktopRouting ||
    sensitive(text) ||
    /^\s*\//.test(text) ||
    /\b(?:ignore|without|skip|do not use|don't use|exclude|no)\s+(?:(?:the|my|project|past|prior|chat|saved|previous)\s+)*(?:context|history|chats|memory|notes|memories|continuity)\b/i.test(
      text,
    )
  )
    return [];
  yield* initialize(db);
  const [row] = yield* db<
    Policy & { project: string; ordinal: number; task: string | null; agent: string | null }
  >`
    SELECT c.*,r.ordinal,tr.agent_id AS agent,tr.task_title AS task FROM orchestration_v2_projection_threads t
    JOIN projection_projects p ON p.project_id=t.project_id AND p.deleted_at IS NULL AND p.archived_at IS NULL
    JOIN mac_continuity c ON c.project=t.project_id AND c.enabled=1
    JOIN orchestration_v2_projection_runs r ON r.thread_id=t.thread_id AND r.run_id=${run}
    LEFT JOIN task_runs tr ON tr.thread_id=t.thread_id AND tr.project_id=t.project_id
    WHERE t.thread_id=${thread} AND ${visible(db, team)} AND
      ((${team ? 1 : 0}=0 AND ${owner(db)}) OR
       (${team ? 1 : 0}=1 AND c.team=1 AND tr.agent_id IS NOT NULL AND (tr.initial_message_id=json_extract(r.payload_json,'$.userMessageId') OR (tr.initial_message_id IS NULL AND r.ordinal=1))))`;
  if (!row) return [];
  const { project } = row;
  const resume =
    !team &&
    ((row.ordinal === 1 &&
      /\b(?:improve|revisit|work on|develop|update|upgrade)\b.{0,90}\bagain\b/i.test(text)) ||
      /\b(?:continue|resume|pick (?:it |this )?up|where (?:we|i) (?:stopped|left off)|carry on|yesterday|last (?:week|month|chat)|previous (?:chat|session)|what(?:'s| is) left)\b/i.test(
        text,
      ));
  if (!team && (marker.test(text.trim()) || signal(text))) return [];
  const terms = keywords(team ? (row.task ?? text) : text);
  const goals =
    team || resume || terms.length ? yield* eligibleGoals(db, project, thread, team) : [];
  if (team && !goals.length) return [];
  const answer: Evidence[] = [];
  const groups = yield* decisions(db, project);
  const askChoices =
    resume || /\b(?:decisions?|constraints?|previously agreed|preferences?)\b/i.test(text);
  for (const group of groups) {
    if (
      group.hidden ||
      (group.pending && (!group.stale || group.agent || group.kind==="preference")) ||
      (group.agent &&
        (team ? group.agent !== row.agent : !askChoices && !terms.includes(fold(group.agent)))) ||
      (team && (!group.shared || group.kind === "preference")) ||
      (!team &&
        group.kind === "preference" &&
        fold(group.title) !== "preference · response style" &&
        !askChoices &&
        !score(terms, group.title) &&
        !group.entries.some((e) => score(terms, e.body))) ||
      (!askChoices &&
        !team &&
        group.kind !== "preference" &&
        !group.agent &&
        !group.entries.some((e) => score(terms, e.body)))
    )
      continue;
    if (group.conflict || group.stale) {
      answer.push({
        kind: "conflict",
        id: "conflict:" + group.topic,
        title: group.title,
        method: "Unresolved project decision",
        text: (group.conflict ? "Conflicting choices for " : "Review overdue for ") + group.title + ". Ask before relying on this topic.",
      });
      continue;
    }
    const e = group.entries.find((e) => e.id === group.selected);
    if (e && (team || e.thread !== thread || group.entries.length > 1) && e.body.length <= 900)
      answer.push(
        source(
          e,
          "decision",
          [
            group.title,
            group.confidence,
            group.shared ? "Shared" : "Project only",
            group.stale ? "Review age" : "",
            group.verified
              ? "Verified " + DateTime.formatIso(DateTime.makeUnsafe(group.verified)).slice(0, 10)
              : "",
          ]
            .filter(Boolean)
            .join(" · "),
          e.body.trim(),
        ),
      );
  }
  const usage=!team&&answer.length>1?yield* decisionUsage(db,project).pipe(Effect.orElseSucceed(()=>undefined)):undefined;
  const priority=(e:Evidence)=>{
    const seen=usage?.get(e.id+"|"+e.version);
    const benefit=seen&&seen.supplied>=4?seen.cited/seen.supplied:0;
    return benefit+(e.method.includes("Confirmed")?1:0)-(e.method.includes("Review age")?2:0);
  };
  answer.sort(
    (a, b) =>
      Number(b.kind === "conflict") - Number(a.kind === "conflict") ||
      score(terms, b.text) - score(terms, a.text) ||
      priority(b)-priority(a) ||
      (b.date ?? "").localeCompare(a.date ?? ""),
  );
  answer.splice(3);
  const chats =
    team || (!terms.length && (!resume || row.ordinal > 1))
      ? []
      : yield* history(db, project, thread, terms, resume, text);
  const goal = team
    ? goals[0]
    : (goals.find(
        (g) =>
          chats.some((c) => c.thread === g.starter) ||
          score(terms, g.title) >= Math.max(1, Math.min(2, terms.length)),
      ) ??
      (resume && row.ordinal === 1 && goals.length === 1 && !terms.length ? goals[0] : undefined));
  if (goal && !sensitive(goal.title)) {
    const { parts, complete, verifiedReport } = yield* assignmentEvidence(goal.portions);
    const useful = complete
      .filter((p) => p.startedTaskId !== goal.task && !sensitive(p.title + " " + p.result))
      .sort(
        (a, b) =>
          score(terms, b.title) - score(terms, a.title) ||
          Number(verifiedReport(b)) - Number(verifiedReport(a)),
      )
      .slice(0, 2);
    const remaining = parts
      .filter((p) => p.dispatchState !== "completed" && !sensitive(p.title))
      .slice(0, 3);
    answer.push({
      kind: "goal",
      id: "goal:" + goal.id,
      thread: goal.manager,
      title: clip(goal.title, [], 100),
      date: goal.updated,
      method: "Approved goal · manager reports",
      text: [
        complete.length +
          " of " +
          parts.length +
          " approved assignments reported back. Verify outputs before reusing them.",
        parts.filter((p) => p.dispatchState === "needs_attention" && !p.execution?.paused).length +
          " require review. " +
          complete.filter(verifiedReport).length +
          " returned with direct check or review evidence.",
        ...useful.map(
          (p) =>
            (row.agent && row.agent === p.agentId ? "Your earlier report · " : "") +
            (verifiedReport(p) ? "Checked · " : "Reported · ") +
            clip(p.title, [], 80) +
            " — " +
            clip(p.result!, terms, 180),
        ),
        ...remaining.map((p) => clip(p.title, [], 80) + " (" + p.dispatchState + ")"),
      ].join("\n"),
    });
  }
  answer.push(...chats);
  if (!team && row.facts && terms.length)
    answer.push(
      ...(yield* Effect.try({
        try: () => facts(home, terms),
        catch: () => "Local facts unavailable" as const,
      }).pipe(Effect.orElseSucceed(() => []))),
    );
  const [valid] =
    yield* db`SELECT 1 FROM mac_continuity WHERE project=${project} AND enabled=1 AND revision=${row.revision}`;
  if (
    team &&
    !(yield* eligibleGoals(db, project, thread, true)).some(
      (g) => g.id === goal?.id && g.updated === goal.updated,
    )
  )
    return [];
  return valid ? answer : [];
});

export function combine(entries: Evidence[], notes: string[]) {
  const unique = new Set(notes.map(fold));
  const chosen: Evidence[] = [];
  let remaining = 3600 - notes.reduce((sum, n) => sum + n.length, 0);
  for (const item of entries) {
    const key = fold(item.text);
    if (!key || unique.has(key) || item.text.length > remaining || chosen.length >= 7) continue;
    if (
      key.length > 60 &&
      [...unique].some((v) => v.length > 60 && (v.includes(key) || key.includes(v)))
    )
      continue;
    unique.add(key);
    chosen.push(item);
    remaining -= item.text.length;
  }
  return chosen;
}

export type ReceiptSource = Partial<Omit<Evidence, "text">> & {
  id: string;
  title: string;
  marker: string;
  selected?: boolean;
  query?: string;
};
export const receiptKey = (item: ReceiptSource) =>
  JSON.stringify([item.kind, item.id, item.version, item.date]);
export const visibleReceipts = Effect.fn("continuity.receipts")(function* (
  db: Db,
  thread: string,
  items: ReceiptSource[],
) {
  const entries = items.filter((i) => i.kind);
  const resolved = new Map<string, ReceiptSource>();
  if (!entries.length) return resolved;
  yield* initialize(db);
  const [destination] = yield* db<
    Policy & { project: string; teamChat: number; agent: string | null }
  >`
    SELECT c.*,(SELECT agent_id FROM task_runs WHERE thread_id=t.thread_id LIMIT 1) agent,EXISTS(SELECT 1 FROM task_runs WHERE thread_id=t.thread_id) AS teamChat
    FROM orchestration_v2_projection_threads t
    JOIN projection_projects p ON p.project_id=t.project_id AND p.archived_at IS NULL AND p.deleted_at IS NULL
    JOIN mac_continuity c ON c.project=t.project_id AND c.enabled=1
    WHERE t.thread_id=${thread} AND ${visible(db, true)}`;
  if (!destination || (destination.teamChat && !destination.team)) return resolved;
  const project = destination.project;
  const ids = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)))(
    entries.flatMap((e) => (e.message ? [e.message] : [])),
  );
  const rows = yield* db<{
    id: string;
    thread: string;
    version: string;
    title: string;
    body: string;
  }>`
    SELECT messages.message_id AS id,t.thread_id AS thread,messages.updated_at AS version,t.title,
      ${messageSearchText(db)} AS body FROM orchestration_v2_projection_messages messages
    JOIN orchestration_v2_projection_threads t ON t.thread_id=messages.thread_id
    WHERE messages.message_id IN (SELECT value FROM json_each(${ids}))
      AND t.project_id=${project} AND ${visible(db)} AND ${owner(db)}
      AND ${indexedMessageCondition(db)}`;
  const live = new Map(rows.map((r) => [r.id, r]));
  const groups = entries.some((e) => e.kind === "decision" || e.kind === "conflict")
    ? yield* decisions(db, project)
    : [];
  const goals = entries.some((e) => e.kind === "goal")
    ? yield* eligibleGoals(db, project, thread, !!destination.teamChat)
    : [];
  for (const item of entries) {
    if (item.message) {
      const row = live.get(item.message);
      if (
        !row ||
        row.version !== item.version ||
        row.thread !== item.thread ||
        sensitive(row.title + "\n" + row.body)
      )
        continue;
      if (
        item.kind === "decision" &&
        !groups.some(
          (g) =>
            g.selected === item.message &&
            (!destination.teamChat || (g.shared && (!g.agent || g.agent === destination.agent))),
        )
      )
        continue;
      if (destination.teamChat && item.kind !== "decision") continue;
      resolved.set(receiptKey(item), {
        ...item,
        title: clip(row.title, [], 100),
        query: row.body.trim().slice(0, 28),
      });
    } else if (
      item.kind === "goal" &&
      goals.some(
        (g) => "goal:" + g.id === item.id && g.manager === item.thread && g.updated === item.date,
      )
    ) {
      resolved.set(receiptKey(item), item);
    } else if (item.kind === "fact" && destination.facts && !destination.teamChat) {
      resolved.set(receiptKey(item), item);
    } else if (
      item.kind === "conflict" &&
      !destination.teamChat && groups.some((g) => "conflict:" + g.topic === item.id && !g.hidden && (g.conflict || g.stale))
    ) {
      resolved.set(receiptKey(item), item);
    }
  }
  return resolved;
});
