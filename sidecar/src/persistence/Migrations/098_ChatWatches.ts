import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE chat_watches (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      checkout TEXT NOT NULL,
      branch TEXT NOT NULL,
      url TEXT NOT NULL,
      host TEXT NOT NULL,
      repository TEXT NOT NULL,
      number INTEGER NOT NULL,
      condition TEXT NOT NULL,
      deadline TEXT NOT NULL,
      status TEXT NOT NULL,
      result TEXT,
      checked_at TEXT,
      next_poll TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX chat_watches_poll_idx ON chat_watches(next_poll) WHERE status = 'watching'`;
  yield* sql`CREATE INDEX chat_watches_thread_idx ON chat_watches(thread_id, created_at DESC)`;
  yield* sql`
    CREATE UNIQUE INDEX chat_watches_active_idx ON chat_watches(thread_id, host, repository, number, condition)
      WHERE status = 'watching'
  `;
});
