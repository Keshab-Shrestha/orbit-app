import { AuthOrchestrationOperateScope } from "@orbit/contracts";
import { summarizePerformance, type AgentOutcome } from "@orbit/shared/agentPerformance";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { authenticateRawRouteWithScope } from "../http.ts";
import { desktopRouting, rankSpecialists, routingProfiles } from "../agents/SpecialistRouting.ts";
import { category, projectOutcomes } from "../agents/AgentEvaluation.ts";

const request = Schema.Struct({
  project: Schema.String,
  steps: Schema.Array(Schema.String.check(Schema.isMaxLength(12000))).check(Schema.isMaxLength(8)),
  tasks: Schema.Array(Schema.String.check(Schema.isMaxLength(128))).check(Schema.isMaxLength(160)),
});

export function suggestions(
  text: string,
  profiles: Awaited<ReturnType<typeof routingProfiles>>,
  history: readonly AgentOutcome[],
) {
  const kind = category(text);
  const related = history.filter((r) => r.category === kind && r.outcome !== "provider");
  const chosen = rankSpecialists(
    profiles.filter((p) => !p.busy),
    text,
    history,
  )[0];
  const good = related.filter(
    (r) =>
      r.outcome === "completed" && !r.issue && (r.rating ?? 5) > 2 && (r.accepted || r.verified),
  );
  const stats = summarizePerformance(good);
  const perModel = [...new Set(good.map((r) => r.model))]
    .map((model) => {
      const rows = related.filter((r) => r.model === model);
      const modelStats = summarizePerformance(good.filter((r) => r.model === model));
      return {
        model,
        rate: modelStats.completed / rows.length,
        count: modelStats.timed,
        ms: modelStats.durationMs,
      };
    })
    .filter((r) => r.count >= 3 && r.ms !== null && r.rate >= 0.8)
    .sort((a, b) => a.ms! - b.ms!);
  const fast = perModel[0],
    slow = perModel.at(-1);
  return {
    agent: chosen?.id ?? null,
    reason: chosen?.reason ?? null,
    samples: stats.timed,
    ms: stats.timed >= 3 ? stats.durationMs : null,
    tokens: stats.metered >= 3 ? stats.tokens : null,
    faster:
      fast && slow && fast !== slow && fast.ms! < 0.75 * slow.ms! && fast.rate >= slow.rate
        ? fast.model +
          " averaged " +
          Math.round(fast.ms! / 1000) +
          "s vs " +
          Math.round(slow.ms! / 1000) +
          "s for " +
          slow.model +
          " on similar work. Review model routing."
        : null,
    repeated: [...new Set(related.map((r) => r.agent))].filter(
      (id) =>
        related
          .filter((r) => r.agent === id)
          .slice(0, 3)
          .filter((r) => r.outcome === "failed").length >= 2,
    ),
  };
}

export const workflowUsage = Effect.fn("workflow.usage")(function* (
  db: SqlClient.SqlClient,
  project: string,
  tasks: readonly string[],
) {
  if (!tasks.length) return [];
  return yield* db<{
    task: string;
    tokens: number | null;
    retries: number;
  }>`WITH RECURSIVE chain(task,thread,run,ordinal) AS (
   SELECT tr.task_id,tr.thread_id,r.run_id,r.ordinal
   FROM task_runs tr JOIN orchestration_v2_projection_threads t ON t.thread_id=tr.thread_id AND t.project_id=tr.project_id
   JOIN orchestration_v2_projection_runs r ON r.thread_id=t.thread_id AND json_extract(r.payload_json,'$.userMessageId')=tr.initial_message_id
   WHERE tr.project_id=${project} AND tr.id='workflow-step:'||tr.task_id AND ${db.in("task_id", tasks)}
     AND t.deleted_at IS NULL AND t.archived_at IS NULL AND json_extract(t.payload_json,'$.guestShare') IS NULL
   UNION
   SELECT c.task,c.thread,r.run_id,r.ordinal FROM chain c JOIN orchestration_v2_projection_runs r
     ON r.thread_id=c.thread AND r.ordinal>c.ordinal AND
     (json_extract(r.payload_json,'$.restartContinuationOfRunId')=c.run OR
      json_extract(r.payload_json,'$.usageLimitContinuationOfRunId')=c.run)
   ), measured AS (
   SELECT c.task,c.run,CASE WHEN json_extract(pt.payload_json,'$.turnTokenUsage.usageStatus')='complete'
     AND json_extract(pt.payload_json,'$.turnTokenUsage.usageScope')='main_agent'
     AND json_extract(pt.payload_json,'$.turnTokenUsage.localCommand') IS NOT 1
     AND (json_extract(pt.payload_json,'$.turnTokenUsage.hasSubagents') IS NOT 1 OR json_extract(pt.payload_json,'$.turnTokenUsage.otherUsage') IS NOT NULL)
     THEN json_extract(pt.payload_json,'$.turnTokenUsage.inputTokens')+json_extract(pt.payload_json,'$.turnTokenUsage.outputTokens')+
       coalesce(json_extract(pt.payload_json,'$.turnTokenUsage.otherUsage.inputTokens'),0)+
       coalesce(json_extract(pt.payload_json,'$.turnTokenUsage.otherUsage.outputTokens'),0) END AS tokens
   FROM chain c LEFT JOIN orchestration_v2_projection_run_attempts a ON a.run_id=c.run AND a.thread_id=c.thread
   LEFT JOIN orchestration_v2_projection_provider_turns pt ON pt.thread_id=c.thread AND pt.run_attempt_id=a.attempt_id
   ) SELECT task, count(DISTINCT run)-1 retries, CASE WHEN count(*)=count(tokens) THEN sum(tokens) END AS tokens FROM measured GROUP BY task`;
});

export const workflowInsightsRoute = HttpRouter.add(
  "POST",
  "/api/rag/workflow-insights",
  Effect.andThen(
    authenticateRawRouteWithScope(AuthOrchestrationOperateScope, true),
    Effect.gen(function* () {
      if (!desktopRouting) return HttpServerResponse.empty({ status: 404 });
      const { project, steps, tasks } = yield* HttpServerRequest.schemaBodyJson(request);
      const db = yield* SqlClient.SqlClient;
      const [visible] =
        yield* db`SELECT 1 FROM projection_projects WHERE project_id=${project} AND deleted_at IS NULL AND archived_at IS NULL`;
      if (!visible) return HttpServerResponse.empty({ status: 404 });
      const outcomes = yield* projectOutcomes(db, project);
      const profiles = yield* Effect.promise(routingProfiles);
      const usage = yield* workflowUsage(db, project, tasks);
      return HttpServerResponse.jsonUnsafe(
        { steps: steps.map((s) => suggestions(s, profiles, outcomes)), usage },
        { headers: { "cache-control": "no-store" } },
      );
    }).pipe(
      Effect.timeout("5 seconds"),
      Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 })),
    ),
  ),
);
