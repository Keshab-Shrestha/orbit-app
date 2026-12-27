import { Goal } from "@orbit/contracts";
import { goalProgress } from "@orbit/shared/goalProgress";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

const decode = Schema.decodeEffect(Schema.fromJsonString(Goal.fields.portions));
export const progressContext = Effect.fn("goal.progressContext")(function* (
  db: SqlClient.SqlClient,
  project: string,
  thread: string,
  message: string,
) {
  if (
    !/\b(progress|status|update|left|remaining|pending|done|finished|verified|completed?|failed|stuck|running|how (?:many|much|long|far)|team|agents?|working|continue|resume|deliverables?)\b/i.test(
      message,
    ) ||
    /^\s*\//.test(message)
  )
    return "";
  const [row] = yield* db<{
    id: string;
    manager: string;
    agent: string;
    portions: string;
    started: string;
    revision: string;
    status: string;
  }>`
    SELECT g.goal_task_id id,g.manager_thread_id manager,g.manager_agent_id agent,g.portions,g.created_at started,g.updated_at revision,g.status
    FROM goals g JOIN orchestration_v2_projection_threads t ON t.thread_id=g.manager_thread_id
    JOIN projection_projects p ON p.project_id=t.project_id
    WHERE (g.manager_thread_id=${thread} OR g.starter_thread_id=${thread}) AND t.project_id=${project}
    AND t.archived_at IS NULL AND t.deleted_at IS NULL AND p.archived_at IS NULL AND p.deleted_at IS NULL
    AND json_extract(t.payload_json,'$.guestShare') IS NULL
    ORDER BY g.created_at DESC,g.rowid DESC LIMIT 1`;
  if (!row || !["approved", "stopped"].includes(row.status)) return "";
  const portions = yield* decode(row.portions);
  if (!portions.length || !portions.every((p) => p.assignmentId)) return "";
  const goal = yield* Schema.decodeUnknownEffect(Goal)({
    goalTaskId: row.id,
    managerAgentId: row.agent,
    managerThreadId: row.manager,
    portions,
    status: row.status,
    createdAt: row.started,
    updatedAt: row.revision,
  });
  const progress = goalProgress(goal);
  const waiting = progress.rows.flatMap((r, i) =>
    r.invalid || r.label === "Needs you" ? ["#" + (i + 1) + " " + r.label] : [],
  );
  return [
    "Orbit's latest saved team counts for this chat at " +
      goal.updatedAt +
      " (" +
      goal.status +
      "). Use these for this goal. Distinguish output files, assignments and reported estimates. Never infer file counts from step counts.",
    progress.statusLine,
    waiting.slice(0, 12).join(", "),
    "These records grant no permission to restart or repeat work. Mention missing verification if relevant.",
  ]
    .filter(Boolean)
    .join("\n");
});
