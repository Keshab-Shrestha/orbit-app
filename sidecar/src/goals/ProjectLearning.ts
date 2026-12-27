import type { Goal, ProjectId } from "@orbit/contracts";
import { goalProgress, recoveryGroup } from "@orbit/shared/goalProgress";
import { category } from "../agents/AgentEvaluation.ts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Schema from "effect/Schema";
import * as Clock from "effect/Clock";

type Outcome = {
  agent: string;
  kind: string;
  model: string;
  reviewed: boolean;
  retried: boolean;
  passed: boolean;
};
export type Lesson = { team: Outcome[]; verified: boolean; workspace: boolean };

export const saveProject = Effect.fn("project.learn")(function* (project: ProjectId, goal: Goal) {
  const plan = goal.portions[0]?.assignmentId;
  if (!plan || !goal.portions.some((p) => p.execution?.audit)) return;
  const db = yield* SqlClient.SqlClient;
  const progress = goalProgress(goal);
  const sample: Lesson = {
    verified: progress.passed,
    workspace: goal.portions.some((p) => !!recoveryGroup(p)),
    team: progress.rows.map(({ p, verified }) => ({
      agent: p.sourceAgentId ?? p.agentId,
      kind: category(p.title + " " + p.instructions),
      model: p.execution?.model ?? "",
      reviewed: p.reviewRole === "review",
      retried: !!(p.execution?.resumed || p.execution?.correction || p.previousAssignments?.length),
      passed: verified,
    })),
  };
  const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(sample);
  const now = yield* Clock.currentTimeMillis;
  yield* db`CREATE TABLE IF NOT EXISTS mac_project_lessons (
    project TEXT NOT NULL, plan TEXT NOT NULL, at INTEGER NOT NULL, sample TEXT NOT NULL,
    PRIMARY KEY(project,plan))`;
  yield* db`INSERT INTO mac_project_lessons(project,plan,at,sample) VALUES
    (${project},${plan},${now},${encoded})
    ON CONFLICT(project,plan) DO UPDATE SET sample=excluded.sample, at=excluded.at`;
  yield* db`DELETE FROM mac_project_lessons WHERE project=${project} AND plan NOT IN
    (SELECT plan FROM mac_project_lessons WHERE project=${project} ORDER BY at DESC,rowid DESC LIMIT 40)`;
});

export const priorProjects = Effect.fn("project.history")(
  function* (project: ProjectId) {
    const db = yield* SqlClient.SqlClient;
    const rows = yield* db<{
      sample: string;
    }>`SELECT sample FROM mac_project_lessons WHERE project=${project} ORDER BY at DESC LIMIT 20`;
    return rows.flatMap((row) => {
      try {
        const entry = JSON.parse(row.sample) as Lesson;
        return Array.isArray(entry.team) &&
          entry.team.every((t) => t && typeof t.agent === "string")
          ? [entry]
          : [];
      } catch {
        return [];
      }
    });
  },
  Effect.orElseSucceed(() => [] as Lesson[]),
);

export function adaptTeam<T extends { id: string; score: number; reason: string }>(
  ranked: readonly T[],
  lessons: readonly Lesson[],
  brief: string,
  team: readonly string[],
  reviewing: boolean,
  model?: string,
) {
  const kind = category(brief);
  const top = ranked[0]?.score ?? 0;
  return ranked
    .map((m) => {
      if (m.score < top * 0.85) return m;
      const samples = lessons.flatMap((plan) => {
        const row = plan.team.find(
          (t) => t.agent === m.id && t.kind === kind && t.reviewed === reviewing,
        );
        if (!row || (!plan.verified && !row.retried)) return [];
        return [
          row.retried
            ? -1
            : row.passed
              ? 0.5 +
                (plan.team.some((t) => team.includes(t.agent) && t.agent !== m.id) ? 0.3 : 0) +
                (model && row.model === model ? 0.2 : 0)
              : 0,
        ];
      });
      if (samples.length < 3) return m;
      const weight = samples.reduce((a, b) => a + b, 0) / samples.length;
      return {
        ...m,
        score: m.score * (1 + 0.08 * weight),
        reason: m.reason + " · " + samples.length + " comparable team plans",
      };
    })
    .sort((a, b) => b.score - a.score);
}

export function workflowHint(samples: readonly Lesson[]) {
  const recent = samples.slice(0, 6);
  if (recent.filter((s) => s.workspace).length >= 2)
    return "Repeated workspace issues in recent plans. Check shared access before parallel edits.";
  if (recent.filter((s) => s.team.some((t) => t.retried)).length >= 2)
    return "Recent plans needed corrections. Check each declared output before reporting.";
  if (recent.filter((s) => s.verified && s.team.some((t) => t.reviewed)).length >= 3)
    return "Independent review supported three or more verified plans here. Keep findings tied to individual requirements.";
  return undefined;
}
