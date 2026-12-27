import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE chat_watches ADD COLUMN remote_branch TEXT`;
  yield* sql`ALTER TABLE chat_watches ADD COLUMN observed_commit TEXT`;
  yield* sql`DROP INDEX chat_watches_active_idx`;
  yield* sql`
    CREATE UNIQUE INDEX chat_watches_active_idx ON chat_watches(thread_id, host, repository, number, condition)
      WHERE status = 'watching' AND remote_branch IS NULL
  `;
  yield* sql`
    CREATE UNIQUE INDEX chat_branch_watches_active_idx
      ON chat_watches(thread_id, checkout, branch, host, repository, remote_branch, condition)
      WHERE status = 'watching' AND remote_branch IS NOT NULL
  `;
});
