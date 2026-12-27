import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// ADR-181 (S1): one persistent manager chat for each Orbit Project.
// `goal_task_id` is the goal of the manager. A new objective of the project reopens that goal (see `GoalService.reopen`).
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS project_teams (
      project_id TEXT PRIMARY KEY,
      manager_agent_id TEXT NOT NULL,
      manager_thread_id TEXT NOT NULL,
      goal_task_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
});
