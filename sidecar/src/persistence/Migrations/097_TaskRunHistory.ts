import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE task_runs ADD COLUMN publication TEXT`;
  yield* sql`ALTER TABLE task_runs ADD COLUMN task_title TEXT`;
  yield* sql`ALTER TABLE task_runs ADD COLUMN initial_message_id TEXT`;
  yield* sql`CREATE INDEX task_run_history_order_idx ON task_runs(started_at DESC)`;
});
