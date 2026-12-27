// @effect-diagnostics nodeBuiltinImport:off -- Read the desktop roster alongside the existing task snapshot.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TaskRun } from "@orbit/contracts";
import { desktopRouting } from "../agents/SpecialistRouting.ts";

// Display only. The receipt belongs to an assignment, not the lifetime of a teammate.
export function withRoutingLabels(runs: TaskRun[]): TaskRun[] {
  const home = process.env.ORBIT_HOME;
  if (!desktopRouting || !home || !runs.some((run) => run.originMessageId)) return runs;
  try {
    const db = new DatabaseSync(join(home, "orbit.sqlite"), { readOnly: true });
    try {
      const agents = new Map(
        db
          .prepare("SELECT id, name, department FROM agents")
          .all()
          .map((row) => [row.id, row]),
      );
      const copies = new Map(
        db
          .prepare(
            "SELECT task_id, assigned_agent_id FROM agent_assignment_receipts WHERE task_id IS NOT NULL AND source_agent_id <> assigned_agent_id",
          )
          .all()
          .map((row) => [row.task_id, row.assigned_agent_id]),
      );
      return runs.map((run) => {
        if (!run.originMessageId || !run.agentId) return run;
        const agent = agents.get(run.agentId);
        if (!agent || typeof agent.name !== "string") return run;
        return {
          ...run,
          routing: {
            name: agent.name,
            ...(typeof agent.department === "string" && agent.department
              ? { department: agent.department }
              : {}),
            busyCopy: copies.get(run.taskId) === run.agentId,
          },
        };
      });
    } finally {
      db.close();
    }
  } catch {
    // Older or unavailable roster databases must never block the task list.
    return runs;
  }
}
