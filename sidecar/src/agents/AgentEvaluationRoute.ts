import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { requireOperateScope } from "../http.ts";
import { desktopRouting } from "./SpecialistRouting.ts";
import { agentOutcomes } from "./AgentEvaluation.ts";

export const evaluationRoute = HttpRouter.add(
  "GET",
  "/api/rag/agent-performance",
  requireOperateScope(
    Effect.gen(function* () {
      if (!desktopRouting) return HttpServerResponse.empty({ status: 404 });
      const db = yield* SqlClient.SqlClient;
      const rows = yield* agentOutcomes(db, null);
      return HttpServerResponse.jsonUnsafe({ rows }, { headers: { "cache-control": "no-store" } });
    }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 }))),
  ),
);
