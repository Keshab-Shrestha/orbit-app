import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// ADR-077: the link between a Board task and the thread an agent works in. The state of a run is the status of its thread.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS task_runs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      agent_id TEXT,
      thread_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      started_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS task_runs_task_started_idx ON task_runs(task_id, started_at)
  `;
});
