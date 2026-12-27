import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE team_portion_recovery (
      task_id TEXT PRIMARY KEY,
      source_run_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('reserved', 'resumed', 'needs_attention')),
      reason TEXT
    )
  `;
});
