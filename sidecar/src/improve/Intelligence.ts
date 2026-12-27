import { AuthOrchestrationOperateScope, isProviderAvailable } from "@orbit/contracts";
import type { IntelligenceReport, WorkResult } from "@orbit/shared/agentPerformance";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { authenticateRawRouteWithScope } from "../http.ts";
import { desktopRouting } from "../agents/SpecialistRouting.ts";
import { readRouting } from "../agents/TaskRouting.ts";
import { agentOutcomes } from "../agents/AgentEvaluation.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { UsageService } from "../usage/UsageService.ts";
import { memoryReview } from "../rag/continuity.ts";
import { changeTrial, propose, updateTrial } from "./RoutingTrials.ts";

const request = Schema.Struct({
  start: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(12000))),
  stop: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(40))),
  memory: Schema.optionalKey(Schema.Boolean),
  reportDays: Schema.optionalKey(Schema.Literals([7,30,365])),
});
export const intelligenceRoute = HttpRouter.add(
  "POST",
  "/api/rag/intelligence",
  Effect.andThen(
    authenticateRawRouteWithScope(AuthOrchestrationOperateScope, true),
    Effect.gen(function* () {
      if (!desktopRouting) return HttpServerResponse.empty({ status: 404 });
      const { start, stop, memory, reportDays } = yield* HttpServerRequest.schemaBodyJson(request);
      const db = yield* SqlClient.SqlClient;
      const now = yield* Clock.currentTimeMillis;
      if(reportDays){
        const rows:WorkResult[]=[];
        yield* agentOutcomes(db,null,[],{rows},undefined,reportDays+1);
        return HttpServerResponse.jsonUnsafe({rows:rows.map(({project,agent,started,ended,outcome,verified,intervention,durationMs,root,task,context})=>({project,agent,started,ended,outcome,verified,intervention,durationMs,delegated:task!==root,skills:context?.filter(x=>x.reported).map(x=>x.name)??[]}))},{headers:{"cache-control":"no-store"}});
      }
      const settings = yield* readRouting(db);
      const registry = yield* ProviderRegistry;
      const providers = yield* registry.getProviders;
      const usage = yield* Effect.serviceOption(UsageService);
      const prices =
        usage._tag === "Some" && usage.value.cachedRates
          ? yield* usage.value.cachedRates.pipe(Effect.orElseSucceed(() => undefined))
          : undefined;
      const results: WorkResult[] = [];
      yield* agentOutcomes(db, null, [], { rows: results, prices });
      let trial = yield* updateTrial(db, results, settings, now, providers);
      let proposals = propose(results, settings, providers, trial);
      if (start !== undefined || stop !== undefined) {
        const proposal = proposals.find((p) => p.key === start);
        if (!(yield* changeTrial(db, trial, proposal, stop, now)))
          return HttpServerResponse.empty({ status: 409 });
        trial = yield* updateTrial(db, results, settings, now, providers);
        proposals = propose(results, settings, providers, trial);
      }
      const report: IntelligenceReport = {
        now,
        results,
        trial,
        proposals,
        automatic: settings.policy.automatic,
        memory: memory
          ? yield* memoryReview(db).pipe(
              Effect.timeout("2 seconds"),
              Effect.orElseSucceed(() => null),
            )
          : null,
        providers: providers
          .filter((p) => p.enabled)
          .map((p) => ({
            instance: p.instanceId,
            ready:
              p.installed &&
              p.status === "ready" &&
              isProviderAvailable(p) &&
              p.auth.status !== "unauthenticated",
            version: p.version,
          })),
      };
      return HttpServerResponse.jsonUnsafe(report, { headers: { "cache-control": "no-store" } });
    }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 }))),
  ),
);
