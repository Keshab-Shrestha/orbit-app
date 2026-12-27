import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { desktopRouting } from "../agents/SpecialistRouting.ts";
import { WorkerRegistry } from "./InternalWorkers.ts";
import { requireOperateScope } from "../http.ts";

// TEMP triggers belong to the Mac writer connection. The bounded journal is durable.
// Store projection identities, never command inputs, results or provider credentials.
export const installJournal = Effect.fn("MacJournal.install")(function* () {
  const db = yield* SqlClient.SqlClient;
  yield* db`CREATE TABLE IF NOT EXISTS mac_process_events(
    seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, ref TEXT NOT NULL,
    state TEXT NOT NULL, at INTEGER NOT NULL)`;
  yield* db`CREATE INDEX IF NOT EXISTS mac_event_lookup ON mac_process_events(kind,ref,seq DESC)`;
  for (const [kind, table, id] of [
    ["Run", "orchestration_v2_projection_runs", "run_id"],
    ["Attempt", "orchestration_v2_projection_run_attempts", "attempt_id"],
    ["Agent", "orchestration_v2_projection_subagents", "subagent_id"],
    ["Node", "orchestration_v2_projection_nodes", "node_id"],
    ["Session", "orchestration_v2_projection_provider_threads", "provider_thread_id"],
    ["Turn", "orchestration_v2_projection_provider_turns", "provider_turn_id"],
    ["Request", "orchestration_v2_projection_runtime_requests", "runtime_request_id"],
    ["Handoff", "orchestration_v2_projection_context_handoffs", "context_handoff_id"],
    ["Transfer", "orchestration_v2_projection_context_transfers", "context_transfer_id"],
    ["Tool", "orchestration_v2_projection_turn_items", "turn_item_id"],
  ] as const) {
    for (const op of ["INSERT", "UPDATE"]) {
      yield* db.unsafe(`CREATE TEMP TRIGGER IF NOT EXISTS mac_${kind}_${op}
        AFTER ${op} ON main.${table}
        WHEN NEW.status IS NOT NULL
          ${op === "UPDATE" ? "AND OLD.status IS NOT NEW.status" : ""}
          ${kind === "Tool" ? "AND NEW.type IN ('command_execution','file_change','mcp_tool_call','tool_call')" : ""}
        BEGIN
          INSERT INTO mac_process_events(kind,ref,state,at)
            SELECT '${kind}',NEW.${id},NEW.status,unixepoch('subsec')*1000
            WHERE NEW.status IS NOT (SELECT state FROM mac_process_events
              WHERE kind='${kind}' AND ref=NEW.${id} ORDER BY seq DESC LIMIT 1);
          DELETE FROM mac_process_events WHERE seq <= (SELECT MAX(seq)-500 FROM mac_process_events)
            OR at < (unixepoch()-604800)*1000;
        END`);
    }
  }
});

export const journalRows = Effect.fn("MacJournal.rows")(function* () {
  const db = yield* SqlClient.SqlClient;
  const rows = yield* db<{kind:string;state:string;time:number;number:number}>`SELECT kind,state,CAST(at AS INTEGER) AS time,
    DENSE_RANK() OVER (ORDER BY kind,ref) AS number
    FROM mac_process_events WHERE at >= (unixepoch()-604800)*1000
    ORDER BY seq DESC LIMIT 500`;
  const registry = yield* WorkerRegistry;
  if (!registry) return rows;

  // Join the engine's existing bounded logs at read time. A plugin can start
  // and finish between UI polls. Never export a PID, command, name or job ID.
  const [{ cutoff } = { cutoff: Infinity }] =
    yield* db<{cutoff:number}>`SELECT (unixepoch()-604800)*1000 AS cutoff`;
  const workers = yield* registry.list;
  const events = workers.flatMap((worker, index) => {
    const kind = worker.providerRole ? "Provider"
      : worker.mode === "process" ? (worker.remoteActions ? "Remote job" : "Plugin")
      : worker.mode === "listener" ? "Listener"
      : worker.mode === "request" ? "Operation" : "Worker";
    return worker.events
      .filter(event => event.at >= cutoff && event.kind !== "registered")
      .map(event => ({kind, state:event.kind, time:event.at, number:index+1}));
  });
  return [...rows, ...events].sort((a,b) => b.time-a.time).slice(0,500);
});
export const journalRoute = HttpRouter.add(
  "GET",
  "/api/rag/process-history",
  requireOperateScope(
    Effect.gen(function* () {
      if (!desktopRouting) return HttpServerResponse.empty({ status: 404 });
      return HttpServerResponse.jsonUnsafe(
        { rows: yield* journalRows() },
        { headers: { "cache-control": "no-store" } },
      );
    }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 }))),
  ),
);
