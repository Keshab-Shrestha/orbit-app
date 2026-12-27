import { AuthOrchestrationOperateScope } from "@orbit/contracts";
import type { LearningReview, LearningSample } from "@orbit/shared/agentPerformance";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { authenticateRawRouteWithScope } from "../http.ts";
import { desktopRouting } from "../agents/SpecialistRouting.ts";
import { agentOutcomes } from "../agents/AgentEvaluation.ts";
import * as Clock from "effect/Clock";
import { readRouting } from "../agents/TaskRouting.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { UsageService } from "../usage/UsageService.ts";
import { hasTrial, updateTrial } from "./RoutingTrials.ts";
import type { Measurements } from "./MeasuredWork.ts";
import { reviewPatterns } from "./Patterns.ts";

const fingerprints = Schema.fromJsonString(Schema.Array(Schema.String));
const collect = Effect.fn("learning.collect")(function* (
  db: SqlClient.SqlClient,
  details?: Measurements,
) {
  const rows: LearningSample[] = [];
  yield* agentOutcomes(db, null, rows, details);
  return { rows, patterns: reviewPatterns(rows) };
});
const setup = (db: SqlClient.SqlClient) => db`CREATE TABLE IF NOT EXISTS mac_learning_reviews (
 id INTEGER PRIMARY KEY CHECK (id=1), reviewed INTEGER NOT NULL, fingerprints TEXT NOT NULL)`;

export const reviewLearning = Effect.fn("learning.review")(function* (db: SqlClient.SqlClient) {
  yield* setup(db);
  const running = yield* hasTrial(db).pipe(Effect.orElseSucceed(() => false));
  const details: Measurements = { rows: [] };
  if (running) {
    const usage = yield* Effect.serviceOption(UsageService);
    if (usage._tag === "Some" && usage.value.cachedRates)
      details.prices = yield* usage.value.cachedRates.pipe(Effect.orElseSucceed(() => undefined));
  }
  const { patterns } = yield* collect(db, running ? details : undefined);
  if (running)
    yield* Effect.gen(function* () {
      const settings = yield* readRouting(db);
      const registry = yield* Effect.serviceOption(ProviderRegistry);
      const providers = registry._tag === "Some" ? yield* registry.value.getProviders : undefined;
      yield* updateTrial(db, details.rows, settings, yield* Clock.currentTimeMillis, providers);
    }).pipe(Effect.ignoreCause());
  const ids = yield* Schema.encodeEffect(fingerprints)(patterns.map((p) => p.id));
  yield* db`INSERT INTO mac_learning_reviews(id,reviewed,fingerprints) VALUES(1,unixepoch()*1000,${ids})
 ON CONFLICT(id) DO UPDATE SET reviewed=excluded.reviewed,fingerprints=excluded.fingerprints`;
});

export const currentLearning = Effect.fn("learning.current")(function* (db: SqlClient.SqlClient) {
  yield* setup(db);
  const [stored] = yield* db<{
    reviewed: number;
    fingerprints: string;
  }>`SELECT reviewed,fingerprints FROM mac_learning_reviews WHERE id=1`;
  const approved = new Set<string>(
    yield* Schema.decodeEffect(fingerprints)(stored?.fingerprints ?? "[]").pipe(
      Effect.orElseSucceed(() => []),
    ),
  );
  const { rows, patterns } = yield* collect(db);
  const report: LearningReview = {
    reviewed: stored?.reviewed ?? null,
    rows,
    patterns: patterns.filter((p) => approved.has(p.id)),
  };
  return report;
});

export const learningRoute = HttpRouter.add(
  "GET",
  "/api/rag/learning-review",
  Effect.andThen(
    authenticateRawRouteWithScope(AuthOrchestrationOperateScope, true),
    Effect.gen(function* () {
      if (!desktopRouting) return HttpServerResponse.empty({ status: 404 });
      const db = yield* SqlClient.SqlClient;
      const report = yield* currentLearning(db);
      return HttpServerResponse.jsonUnsafe(report, { headers: { "cache-control": "no-store" } });
    }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 }))),
  ),
);
