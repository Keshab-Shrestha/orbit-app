import { AuthOrchestrationOperateScope, TaskRoutingPolicy as Policy } from "@orbit/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { authenticateRawRouteWithScope } from "../http.ts";
import { desktopRouting } from "./SpecialistRouting.ts";
import { readRouting, saveRouting } from "./TaskRouting.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";

const request = Schema.Struct({
  revision: Schema.optionalKey(Schema.Int),
  policy: Schema.optionalKey(Policy),
});
export const routingRoute = HttpRouter.add(
  "POST",
  "/api/rag/task-routing",
  Effect.andThen(
    authenticateRawRouteWithScope(AuthOrchestrationOperateScope, true),
    Effect.gen(function* () {
      if (!desktopRouting) return HttpServerResponse.empty({ status: 404 });
      const db = yield* SqlClient.SqlClient;
      const current = yield* readRouting(db);
      const { revision, policy } = yield* HttpServerRequest.schemaBodyJson(request);
      const reply = (data: typeof current) =>
        HttpServerResponse.jsonUnsafe(data, { headers: { "cache-control": "no-store" } });
      if (!policy) return reply(current);
      if (revision !== current.revision) return HttpServerResponse.empty({ status: 409 });
      const ids = policy.models.map((m) => JSON.stringify([m.instanceId, m.model]));
      if (new Set(ids).size !== ids.length || ids.length > 128 || (policy.automatic && !ids.length))
        return HttpServerResponse.empty({ status: 400 });
      const added = policy.models.filter(
        (m) => !current.policy.models.some((r) => r.instanceId === m.instanceId && r.model === m.model),
      );
      if (added.length) {
        const registry = yield* ProviderRegistry;
        const providers = yield* registry.getProviders;
        if (
          !added.every((m) =>
            providers.some(
              (p) =>
                p.enabled &&
                p.instanceId === m.instanceId &&
                p.models.some((entry) => entry.slug === m.model && !entry.isLegacy),
            ),
          )
        )
          return HttpServerResponse.empty({ status: 409 });
      }
      if (!(yield* saveRouting(db, revision, policy))) return HttpServerResponse.empty({ status: 409 });
      return reply({ revision: revision + 1, policy });
    }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 }))),
  ),
);
