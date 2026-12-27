import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Only fingerprints and projection identifiers. A lost remote acknowledgement
// must not free capacity or authorize placement on a different machine.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE delegation_slots (
    request_key TEXT PRIMARY KEY, binding TEXT NOT NULL,
    parent_id TEXT NOT NULL, environment_id TEXT NOT NULL,
    requested_at INTEGER NOT NULL, task_id TEXT
  )`;
  yield* sql`CREATE INDEX pending_delegations ON delegation_slots(requested_at) WHERE task_id IS NULL`;
});
