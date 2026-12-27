import * as Config from "effect/Config";
import { projectSources, sensitive } from "./continuity.ts";
import { signal, marker } from "./memorySignals.ts";
import { mergeableNotes } from "./noteScope.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { desktopRouting } from "../agents/SpecialistRouting.ts";
import { requireOperateScope } from "../http.ts";

const cursor = Schema.Struct({ since: Schema.String, after: Schema.String, run: Schema.String });
const headers = { "cache-control": "no-store" };
const inquiry =
  /\b(research|investigate|search|look up|find out|explain|teach me|learn about|tell me about|how (?:do|does|can|is|to)|what (?:is|are|does)|why (?:is|does)|compare|summari[sz]e|rag)\b|調べ|教えて|について|とは|解説|検索|比較|リサーチ/iu;
const privateText =
  /(?:\b(?:password|passphrase|api[ _-]?key|secret|authorization|access[ _-]?token)\s*[:=]|-----BEGIN [^-]*PRIVATE KEY|\b(?:sk-|ghp_|github_pat_|xox[baprs]-)[\w-]{12,}|\bBearer\s+\S+|do not (?:save|remember)|don't (?:save|remember)|保存しない)/i;

// Only completed, owner-initiated turns. Never return reasoning, command output,
// system messages or attachment contents to the memory writer.
export const researchRoute = HttpRouter.add(
  "POST",
  "/api/rag/research",
  requireOperateScope(
    Effect.gen(function* () {
      const db = yield* Effect.serviceOption(SqlClient.SqlClient);
      if (!desktopRouting || db._tag === "None") return HttpServerResponse.empty({ status: 404 });
      const { since, after, run } = yield* HttpServerRequest.schemaBodyJson(cursor);
      const rows = yield* db.value<{
        id: string;
        thread: string;
        at: string;
        question: string;
        answer: string | null;
        searches: string | null;
      }>`
      SELECT r.run_id id,r.thread_id thread,r.completed_at at,json_extract(q.payload_json,'$.text') question,
        (SELECT json_extract(a.payload_json,'$.text') FROM orchestration_v2_projection_turn_items a
         WHERE a.run_id=r.run_id AND a.type='assistant_message' AND a.status='completed'
         AND coalesce(json_extract(a.payload_json,'$.phase'),'final_answer')='final_answer'
         ORDER BY a.ordinal DESC LIMIT 1) answer,
        (SELECT group_concat(DISTINCT p.value) FROM orchestration_v2_projection_turn_items w,
           json_each(w.payload_json,'$.patterns') p
         WHERE w.run_id=r.run_id AND w.type='web_search' AND w.status='completed' AND p.type='text') searches
      FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_projection_threads t ON t.thread_id=r.thread_id AND t.deleted_at IS NULL
      JOIN orchestration_v2_projection_turn_items q ON q.run_id=r.run_id AND q.type='user_message'
       AND json_extract(q.payload_json,'$.messageId')=json_extract(r.payload_json,'$.userMessageId')
      WHERE r.status='completed' AND r.requested_at >= ${since} AND (r.completed_at,r.run_id) > (${after},${run})
        AND json_extract(q.payload_json,'$.createdBy')='user'
        AND json_extract(q.payload_json,'$.creationSource')='web'
      ORDER BY r.completed_at,r.run_id LIMIT 12
    `;
      const home = yield* Config.String("ORBIT_HOME");
      const output = yield* Effect.forEach(rows, ({ id, thread, at, question, answer, searches }) =>
        Effect.gen(function* () {
          if (
            !question ||
            signal(question) ||
            marker.test(question.trim()) ||
            !answer?.trim() ||
            (!searches && !inquiry.test(question)) ||
            sensitive([question, answer, searches].join("\n")) ||
            privateText.test([question, answer, searches].join("\n"))
          )
            return { id, at };
          const threads = yield* projectSources(db.value, thread);
          if (!threads.has(thread)) return { id, at };
          const mergeable = yield* Effect.try({
            try: () => mergeableNotes(home, threads),
            catch: () => "Project sources unavailable" as const,
          });
          const references = searches
            ?.split(",")
            .map((s) => s.replace(/[?#].*$/, ""))
            .join("\n")
            .slice(0, 1800);
          const title = question.replace(/\s+/g, " ").trim().slice(0, 140);
          const body = [
            "Chat research · " + at.slice(0, 10),
            question.slice(0, 3000),
            answer.trim().slice(0, 35000),
            references && "Search references\n" + references,
          ]
            .filter(Boolean)
            .join("\n\n");
          return { id, thread, at, title, body, mergeable };
        }),
      );
      return HttpServerResponse.jsonUnsafe(output, { headers });
    }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503, headers }))),
  ),
);
