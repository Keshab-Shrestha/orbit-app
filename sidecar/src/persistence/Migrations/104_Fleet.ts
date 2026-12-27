import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE fleet_membership (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), fleet TEXT NOT NULL,
    profile TEXT NOT NULL, serial INTEGER NOT NULL DEFAULT 0)`;
  yield* sql`CREATE TABLE fleet_board_launches (id TEXT PRIMARY KEY, task_id TEXT NOT NULL)`;
});
