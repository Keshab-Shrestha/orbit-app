import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { desktopRouting } from "../agents/SpecialistRouting.ts";
import { requireOperateScope } from "../http.ts";
import {
  indexedMessageCondition,
  messageSearchText,
} from "../orchestration-v2/messageSearchIndex.ts";
import { unsafe } from "./chatRecall.ts";

const request = Schema.Struct({
  project: Schema.String,
  query: Schema.String,
  role: Schema.Literals(["all", "user", "assistant"]),
  archived: Schema.Boolean,
  since: Schema.String,
  before: Schema.String,
  message: Schema.optionalKey(Schema.String),
  offset: Schema.optionalKey(Schema.Int),
  cursor: Schema.optionalKey(Schema.Struct({ date: Schema.String, id: Schema.String })),
});
export type HistoryInput = typeof request.Type;
type Hit = {
  thread: string;
  id: string;
  title: string;
  date: string;
  version: string;
  role: string;
  body: string;
};

export const projectHistoryPage = Effect.fn("projectHistoryPage")(function* (input: HistoryInput) {
  const db = yield* SqlClient.SqlClient;
  const query = input.query.trim();
  if (!input.project || (!input.message && query.length < 2) || query.length > 160)
    return { rows: [], next: null };
  const text = messageSearchText(db);
  const cursor = input.message ? undefined : input.cursor;
  // SQLite lower() handles ASCII only. Match non-ASCII queries in bounded batches.
  const unicode = /[^\x00-\x7f]/.test(query);
  const needle = query.normalize("NFC").toLowerCase();
  const rows = yield* db<Hit>`
    SELECT messages.message_id AS id, t.thread_id AS thread,t.title,
      messages.role,messages.created_at AS date,messages.updated_at AS version,
      ${text} AS body
    FROM orchestration_v2_projection_messages messages
    JOIN orchestration_v2_projection_threads t ON t.thread_id=messages.thread_id
    JOIN projection_projects p ON p.project_id=t.project_id
    WHERE t.project_id=${input.project} AND p.deleted_at IS NULL AND p.archived_at IS NULL
      AND t.deleted_at IS NULL AND (${input.archived ? 1 : 0}=1 OR t.archived_at IS NULL)
      AND json_extract(t.payload_json,'$.createdBy')='user'
      AND json_extract(t.payload_json,'$.creationSource')='web'
      AND json_extract(t.payload_json,'$.lineage.relationshipToParent') IS NULL
      AND json_extract(t.payload_json,'$.lineage.sideChat') IS NOT 1
      AND json_extract(t.payload_json,'$.delegatedFrom') IS NULL
      AND ${indexedMessageCondition(db)}
      AND (${input.role}='all' OR messages.role=${input.role})
      AND messages.created_at>=${input.since} AND messages.created_at<${input.before || "9999"}
      AND (${input.message ?? null} IS NULL OR messages.message_id=${input.message ?? null})
      AND (${cursor?.date ?? null} IS NULL OR (messages.created_at,messages.message_id)<(${cursor?.date ?? null},${cursor?.id ?? null}))
      AND (${unicode ? 1 : 0}=1 OR instr(lower(${text}),lower(${query}))>0)
    ORDER BY messages.created_at DESC, messages.message_id DESC LIMIT 51`;
  const seen = new Set<string>();
  const results = [];
  let examined = 0;
  for (const { body, ...hit } of rows.slice(0, 50)) {
    examined++;
    if (!body || unsafe.test(body) || unsafe.test(hit.title) || seen.has(body)) continue;
    // Keep offsets in the original UTF-16 source even for decomposed accents.
    const folded = body.normalize("NFC").toLowerCase();
    let position = folded.indexOf(needle);
    if (position > 0 && folded.length !== body.length) {
      let length = 0;
      for (const segment of new Intl.Segmenter(undefined, {granularity:"grapheme"}).segment(body)) {
        if (length >= position) { position = segment.index; break; }
        length += segment.segment.normalize("NFC").toLowerCase().length;
      }
    }
    if (position < 0) continue;
    seen.add(body);
    const offset =
      input.message && !query && input.offset !== undefined
        ? input.offset
        : Math.max(0, position - 100);
    if (offset < 0 || offset >= body.length) continue;
    results.push({
      ...hit,
      offset,
      excerpt:
        (offset ? "…" : "") +
        body.slice(offset, offset + 420) +
        (body.length > offset + 420 ? "…" : ""),
    });
    if (results.length === 8) break;
  }
  const last = rows[examined - 1];
  return {
    rows: results,
    next:
      last && !input.message && examined < rows.length ? { date: last.date, id: last.id } : null,
  };
});

export const searchProjectHistory = Effect.fn("searchProjectHistory")(function* (
  input: HistoryInput,
) {
  return (yield* projectHistoryPage(input)).rows;
});

export const historyRoute = HttpRouter.add(
  "POST",
  "/api/rag/project-history",
  requireOperateScope(
    Effect.gen(function* () {
      if (!desktopRouting) return HttpServerResponse.empty({ status: 404 });
      const input = yield* HttpServerRequest.schemaBodyJson(request);
      const page = yield* projectHistoryPage(input);
      return HttpServerResponse.jsonUnsafe(page, { headers: { "cache-control": "no-store" } });
    }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 }))),
  ),
);

const styles = Schema.Literals(["inherit", "concise", "detailed", "steps"]);
const preferences = Schema.Struct({
  project: Schema.String,
  scope: Schema.Literals(["chat", "project", "personal"]),
  thread: Schema.optionalKey(Schema.String),
  style: Schema.optionalKey(styles),
  revision: Schema.optionalKey(Schema.Number),
  days: Schema.optionalKey(Schema.Literals([1, 7, 30])),
});
type Style = typeof styles.Type;
type Preference = { expires?: number | null; style: Style; revision: number; previous?: Style | null };
export const preference = Effect.fn("projectHistory.preference")(function* (
  db: SqlClient.SqlClient,
  input: typeof preferences.Type,
) {
  if (input.scope === "chat" && !input.thread) return null;
  const key =
    input.scope === "personal"
      ? "personal"
      : input.scope === "chat"
        ? "chat:" + input.project.length + ":" + input.project + ":" + input.thread
        : "project:" + input.project;
  yield* db`CREATE TABLE IF NOT EXISTS mac_reply_style(scope TEXT PRIMARY KEY,style TEXT NOT NULL,revision INTEGER NOT NULL)`;
  yield* db`CREATE TABLE IF NOT EXISTS mac_reply_previous(scope TEXT PRIMARY KEY,style TEXT NOT NULL)`;
  yield* db`CREATE TRIGGER IF NOT EXISTS mac_reply_style_undo AFTER UPDATE OF style ON mac_reply_style
    WHEN old.style <> new.style BEGIN
    INSERT INTO mac_reply_previous VALUES(old.scope,old.style)
    ON CONFLICT(scope) DO UPDATE SET style=excluded.style; END`;
  yield* db`CREATE TABLE IF NOT EXISTS mac_reply_expiry(scope TEXT PRIMARY KEY, expires INTEGER NOT NULL)`;
  const now = yield* Clock.currentTimeMillis;
  return yield* db.withTransaction(Effect.gen(function* () {
    // Expiration advances the revision as well, invalidating any pending confirmation.
    const expired = yield* db`DELETE FROM mac_reply_expiry WHERE scope=${key} AND expires<=${now} RETURNING scope`;
    if (expired.length) {
      yield* db`UPDATE mac_reply_style SET style='inherit',revision=revision+1 WHERE scope=${key}`;
      yield* db`DELETE FROM mac_reply_previous WHERE scope=${key}`;
    }
    if (input.style !== undefined && input.revision !== undefined) {
      yield* db`INSERT OR IGNORE INTO mac_reply_style VALUES(${key},'inherit',0)`;
      const changed = yield* db`UPDATE mac_reply_style SET style=${input.style},revision=revision+1
        WHERE scope=${key} AND revision=${input.revision} RETURNING revision`;
      if (!changed.length) return null;
      if (input.days && input.style !== "inherit")
        yield* db`INSERT OR REPLACE INTO mac_reply_expiry VALUES(${key},${now + input.days * 86400000})`;
      else yield* db`DELETE FROM mac_reply_expiry WHERE scope=${key}`;
    }
    const [row] = yield* db<Preference>`SELECT current.style,current.revision,prior.style AS previous,e.expires
      FROM mac_reply_style current LEFT JOIN mac_reply_previous prior USING(scope)
      LEFT JOIN mac_reply_expiry e USING(scope) WHERE current.scope=${key}`;
    return row ?? { style: "inherit" as const, revision: 0 };
  }));
});

export const styleContext = Effect.fn("projectHistory.styleContext")(function* (
  db: SqlClient.SqlClient,
  project: string,
  thread?: string,
) {
  const chat = thread ? yield* preference(db, { scope: "chat", project, thread }) : null;
  const local =
    chat && chat.style !== "inherit" ? chat : yield* preference(db, { scope: "project", project });
  const chosen =
    local?.style === "inherit" ? yield* preference(db, { scope: "personal", project }) : local;
  const source = chosen === chat ? "chat" : chosen === local ? "project" : "personal";
  const provenance = "Owner reply preference (" + source + " revision " + (chosen?.revision ?? 0) + "). ";
  switch (chosen?.style) {
    case "concise":
      return provenance + "Prefer concise answers unless the user requests otherwise.";
    case "detailed":
      return provenance + "Prefer detailed explanations unless the user requests otherwise.";
    case "steps":
      return provenance + "Prefer numbered steps unless the user requests otherwise.";
    default:
      return "";
  }
});
export const styleRoute = HttpRouter.add(
  "POST",
  "/api/rag/reply-style",
  requireOperateScope(
    Effect.gen(function* () {
      if (!desktopRouting) return HttpServerResponse.empty({ status: 404 });
      const db = yield* SqlClient.SqlClient;
      const result = yield* preference(db, yield* HttpServerRequest.schemaBodyJson(preferences));
      return result
        ? HttpServerResponse.jsonUnsafe(result, { headers: { "cache-control": "no-store" } })
        : HttpServerResponse.empty({ status: 409 });
    }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 }))),
  ),
);

// The handoff projection is already versioned by target run. Keep a single
// source of truth and return coverage metadata only, never historical prompts.
const checkpointScope = Schema.Struct({
  project: Schema.String,
  thread: Schema.String,
  restore: Schema.optionalKey(Schema.Struct({ id: Schema.String, updated: Schema.String })),
});
export const checkpointHistory = Effect.fn("projectHistory.checkpoints")(function* (
  input: typeof checkpointScope.Type,
) {
  const db = yield* SqlClient.SqlClient;
  return yield* db<{
    status: string;
    delivery: string | null;
    first: number;
    last: number;
    included: number | null;
    omitted: number | null;
    updated: string;
    id: string;
  }>`SELECT h.context_handoff_id AS id,h.status, h.updated_at AS updated,
      json_extract(h.payload_json,'$.delivery.status') AS delivery,
      json_extract(h.payload_json,'$.coveredRunOrdinals.from') AS first,
      json_extract(h.payload_json,'$.coveredRunOrdinals.to') AS last,
      json_array_length(h.payload_json,'$.history.messages') AS included,
      json_extract(h.payload_json,'$.history.omittedItems') AS omitted
    FROM orchestration_v2_projection_context_handoffs h
    JOIN orchestration_v2_projection_threads t ON t.thread_id=h.thread_id
    JOIN projection_projects p ON p.project_id=t.project_id
    WHERE t.project_id=${input.project} AND t.thread_id=${input.thread}
      AND p.archived_at IS NULL AND p.deleted_at IS NULL AND t.deleted_at IS NULL AND t.archived_at IS NULL
      AND json_extract(t.payload_json,'$.createdBy')='user'
      AND json_extract(t.payload_json,'$.creationSource')='web'
      AND json_extract(t.payload_json,'$.delegatedFrom') IS NULL
      AND json_extract(t.payload_json,'$.lineage.relationshipToParent') IS NULL
      AND json_extract(t.payload_json,'$.lineage.sideChat') IS NOT 1
    ORDER BY h.updated_at DESC,h.context_handoff_id DESC LIMIT 5`;
});
// The selection must still be a confirmed, current owner-chat handoff.
// Read in one snapshot and return only quoted text. Never restore tool or approval state.
export const restoreCheckpoint = Effect.fn("projectHistory.restore")(function* (
  input: typeof checkpointScope.Type,
) {
  const db = yield* SqlClient.SqlClient;
  return yield* db.withTransaction(
    Effect.gen(function* () {
      const selected = input.restore;
      if (!selected) return null;
      const row = (yield* checkpointHistory(input)).find(
        (r) => r.id === selected.id && r.updated === selected.updated,
      );
      if (!row || row.status !== "ready" || !["inline", "injected"].includes(row.delivery ?? ""))
        return null;
      const [source] = yield* db<{
        summary: string | null;
      }>`SELECT json_extract(payload_json,'$.summaryText') AS summary
      FROM orchestration_v2_projection_context_handoffs WHERE thread_id=${input.thread}
      AND context_handoff_id=${row.id} AND updated_at=${row.updated}
      AND strategy IN ('full_thread_summary','delta_since_target_last_seen')`;
      const summary = source?.summary?.trim();
      if (!summary || unsafe.test(summary)) return null;
      return { summary: summary.slice(0, 12000), truncated: summary.length > 12000 };
    }),
  );
});
// Compare opaque provider IDs locally. Presence alone never claims a live connection.
export const sessionContinuity = Effect.fn("projectHistory.sessionContinuity")(function* (
  input: typeof checkpointScope.Type,
) {
  const db = yield* SqlClient.SqlClient;
  const [latest, previous] = yield* db<{
    ordinal: number;
    instance: string;
    binding: string;
    native: string | null;
  }>`
    SELECT r.ordinal,a.provider_instance_id AS instance,a.provider_thread_id AS binding,
      json_extract(a.payload_json,'$.nativeThreadId') AS native
    FROM orchestration_v2_projection_runs r
    JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id AND a.thread_id=r.thread_id
      AND a.attempt_id=json_extract(r.payload_json,'$.activeAttemptId')
    JOIN orchestration_v2_projection_threads t ON t.thread_id=r.thread_id
    JOIN projection_projects p ON p.project_id=t.project_id
    WHERE t.project_id=${input.project} AND t.thread_id=${input.thread}
      AND p.archived_at IS NULL AND p.deleted_at IS NULL AND t.deleted_at IS NULL AND t.archived_at IS NULL
      AND json_extract(t.payload_json,'$.createdBy')='user'
      AND json_extract(t.payload_json,'$.creationSource')='web'
      AND json_extract(t.payload_json,'$.delegatedFrom') IS NULL
      AND json_extract(t.payload_json,'$.lineage.relationshipToParent') IS NULL
      AND json_extract(t.payload_json,'$.lineage.sideChat') IS NOT 1
      AND a.status='completed' AND r.status='completed'
    ORDER BY r.ordinal DESC LIMIT 2`;
  if (!latest?.native) return null;
  if (!previous?.native) return "Native session recorded for run " + latest.ordinal + ".";
  const same =
    latest.native === previous.native &&
    latest.binding === previous.binding &&
    latest.instance === previous.instance;
  return (
    "Runs " +
    previous.ordinal +
    " and " +
    latest.ordinal +
    (same ? " used the same native session." : " used different native sessions.")
  );
});
// Reference projected operations by local run and item position only.
// A provider status does not verify the outcome of an external side effect.
export const checkpointReport = Effect.fn("projectHistory.report")(function* (
  input: typeof checkpointScope.Type,
) {
  const db = yield* SqlClient.SqlClient;
  const rows = yield* checkpointHistory(input);
  return yield* Effect.forEach(rows, (row) => Effect.gen(function* () {
    const operations = yield* db<{run:number; position:number; kind:string; state:string}>`
      SELECT r.ordinal AS run, i.ordinal AS position,
        CASE i.type WHEN 'command_execution' THEN 'Command' WHEN 'file_change' THEN 'File change'
          WHEN 'mcp_tool_call' THEN 'MCP' ELSE 'Tool' END AS kind,
        CASE WHEN i.status IN ('completed','failed','running','in_progress','cancelled','interrupted')
          THEN i.status ELSE 'unconfirmed' END AS state
      FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_projection_turn_items i ON i.run_id=r.run_id AND i.thread_id=r.thread_id
      WHERE r.thread_id=${input.thread} AND r.ordinal BETWEEN ${row.first} AND ${row.last}
        AND i.type IN ('command_execution','file_change','tool_call','mcp_tool_call')
      ORDER BY r.ordinal DESC, i.ordinal DESC, i.turn_item_id DESC LIMIT 4`;
    return {...row, operations:operations.slice(0,3), more:operations.length>3};
  }));
});
export const checkpointRoute = HttpRouter.add(
  "POST",
  "/api/rag/context-checkpoints",
  requireOperateScope(
    Effect.gen(function* () {
      if (!desktopRouting) return HttpServerResponse.empty({ status: 404 });
      const input = yield* HttpServerRequest.schemaBodyJson(checkpointScope);
      const result = input.restore
        ? yield* restoreCheckpoint(input)
        : { rows: yield* checkpointReport(input), continuity: yield* sessionContinuity(input) };
      if (!result) return HttpServerResponse.empty({ status: 409 });
      return HttpServerResponse.jsonUnsafe(result, { headers: { "cache-control": "no-store" } });
    }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 }))),
  ),
);
