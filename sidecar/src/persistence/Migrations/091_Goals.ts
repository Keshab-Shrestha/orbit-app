import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// ADR-134 (G3): a goal is a Board task that a manager plans. The owner approves the split before the manager starts any portion.
// `portions` holds JSON: [{agentId, agentName, title, instructions, startedTaskId}].
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS goals (
      goal_task_id TEXT PRIMARY KEY,
      manager_agent_id TEXT NOT NULL,
      manager_thread_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('planning','proposed','approved','stopped')),
      portions TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
});
