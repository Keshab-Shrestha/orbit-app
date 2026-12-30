import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import { CHECKOUT_WAIT } from "../orchestration-v2/EffectOutbox.ts";
import { checkoutHolders, inspectCheckout, managersOf } from "../workspace/checkoutOwnership.ts";
import {
  AuthFilesystemReadScope,
  AuthDiagnosticsReadScope,
  AuthEnvironmentMaintainScope,
} from "@orbit/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { authenticateRawRouteWithScope } from "../http.ts";
import { processReadings } from "./AgentReadings.ts";
import { macResources, macSnapshot } from "./MacResources.ts";
import { monitorSnapshot } from "./MacMonitor.ts";
import { buildCleanup, scanStorage, trashReviewed } from "./MacStorage.ts";

const input = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("checkout"),
    project: Schema.String,
    verify: Schema.Boolean,
  }),
  Schema.Struct({ action: Schema.Literal("waits") }),
  Schema.Struct({ action: Schema.Literal("agents") }),
  Schema.Struct({ action: Schema.Literal("status") }),
  Schema.Struct({ action: Schema.Literal("cleanup"), enabled: Schema.optional(Schema.Boolean) }),
  Schema.Struct({ action: Schema.Literal("review") }),
  Schema.Struct({ action: Schema.Literal("trash"), token: Schema.String }),
]);
export const macResourcesRoute = HttpRouter.add(
  "POST",
  "/api/rag/mac-resources",
  Effect.gen(function* () {
    if (!macResources) return HttpServerResponse.empty({ status: 404 });
    const body = yield* HttpServerRequest.schemaBodyJson(input);
    const data = (value: unknown) =>
      HttpServerResponse.jsonUnsafe(value, { headers: { "cache-control": "no-store" } });
    if (body.action === "checkout") {
      yield* authenticateRawRouteWithScope(AuthFilesystemReadScope, true);
      const db = yield* SqlClient.SqlClient;
      const [row] = yield* db<{
        workspace_root: string;
      }>`SELECT workspace_root FROM projection_projects WHERE project_id=${body.project} AND archived_at IS NULL AND deleted_at IS NULL`;
      if (!row?.workspace_root) return HttpServerResponse.empty({ status: 404 });
      const dir = (yield* ServerConfig.ServerConfig).stateDir;
      const state = yield* Effect.promise(() =>
        inspectCheckout(dir, row.workspace_root, body.verify).catch(() => null),
      );
      return state ? data(state) : HttpServerResponse.empty({ status: 503 });
    }
    if (body.action === "waits") {
      yield* authenticateRawRouteWithScope(AuthFilesystemReadScope, true);
      const db = yield* SqlClient.SqlClient;
      const rows = yield* db<{ thread: string; folder: string }>`
        SELECT DISTINCT o.thread_id AS thread,
          COALESCE(json_extract(t.payload_json, '$.worktreePath'), p.workspace_root) AS folder
        FROM orchestration_v2_effect_outbox o
        JOIN orchestration_v2_projection_threads t ON t.thread_id = o.thread_id
        JOIN projection_projects p ON p.project_id = t.project_id
        WHERE o.status IN ('pending', 'running') AND o.last_error = ${CHECKOUT_WAIT}`;
      if (!rows.length) return data([]);
      const dir = (yield* ServerConfig.ServerConfig).stateDir;
      const holders = yield* Effect.try({
        try: () => checkoutHolders(dir, rows.map((row) => row.folder)),
        catch: () => "unavailable" as const,
      }).pipe(Effect.orElseSucceed(() => null));
      if (!holders) return HttpServerResponse.empty({ status: 503 });
      const waits = yield* Effect.forEach(rows, ({ thread }, index) =>
        managersOf(db, thread).pipe(
          Effect.map((managers) => {
            const blocker = holders[index]?.find((id) => id !== thread && !managers.includes(id));
            // Without a blocker the chat starts within one retry.
            return blocker ? [{ thread, blocker }] : [];
          }),
        ),
      );
      return data(waits.flat());
    }
    if (body.action === "agents") {
      yield* authenticateRawRouteWithScope(AuthDiagnosticsReadScope, true);
      return data({ at: monitorSnapshot().processAt, agents: processReadings() });
    }
    if (body.action === "status") {
      yield* authenticateRawRouteWithScope(AuthDiagnosticsReadScope);
      return data({ ...macSnapshot(), ...monitorSnapshot() });
    }
    yield* authenticateRawRouteWithScope(AuthEnvironmentMaintainScope, true);
    if (body.action === "cleanup")
      return data(yield* Effect.promise(() => buildCleanup(body.enabled)));
    if (body.action === "review") return data(yield* Effect.promise(scanStorage));
    const result = yield* Effect.promise(() => trashReviewed(body.token));
    return result ? data(result) : HttpServerResponse.empty({ status: 409 });
  }),
);
