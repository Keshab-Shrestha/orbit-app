import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// ADR-181 (S2): the chat of an agent in a project. A new task for the same agent in the same project continues this chat.
// `parent_thread_id` is the chat that delegated it (the manager chat). Only that chat gets the answer of a follow-up.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS project_agent_threads (
      project_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      parent_thread_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, agent_id)
    )
  `;
});
