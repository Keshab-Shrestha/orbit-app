import {
  experiences,
  localBenchmark,
  matchingRun,
  reviewExperience,
  publishExperience,
  revokeExperience,
} from "./Experience.ts";
import { AuthOrchestrationOperateScope } from "@orbit/contracts";
import {
  running,
  operationSummary,
  type Operation,
  type OperationSpec,
} from "@orbit/shared/operation";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { authenticateRawRouteWithScope } from "../http.ts";
import { macResources } from "../background/MacResources.ts";
import { projectMap, batchSources } from "../goals/ProjectMap.ts";
import { permitted } from "../goals/ProjectFiles.ts";
import { auditBatch,auditItems,previewImpact } from "./ProjectImpact.ts";
import { fingerprints, inspectOutputs, recorded } from "../goals/ProjectAudit.ts";
import { workspaceStamp } from "../goals/WorkspaceContinuity.ts";
import {
  initOperations,
  insertOperation,
  listOperations,
  prepareOperation,
  readOperation,
  roster,
  saveOperation,
  validLimits,
} from "./OperationStore.ts";

const text = (max: number) => Schema.String.check(Schema.isMaxLength(max));
const limits = {
  minutes: Schema.Number,
  tokens: Schema.Number,
  dollars: Schema.Number,
  perMillion: Schema.Number,
  concurrency: Schema.Number,
  retries: Schema.Number,
};
const spec = Schema.Struct({
  ...limits,
  experience: Schema.optionalKey(Schema.Struct({ id: text(64), version: text(64) })),
  project: text(160),
  name: text(100),
  instruction: text(8000),
  criteria: text(3000),
  workers: Schema.Array(text(120)).check(Schema.isMaxLength(20)),
  reviewer: text(120),
  folder: text(400),
  output: text(400),
  items: Schema.Array(text(400)).check(Schema.isMaxLength(2000)),
});
const request = Schema.Struct({
  action: Schema.Literals([
    "list",
    "impact",
    "methods",
    "sharing",
    "publish",
    "withdraw",
    "expand",
    "preview",
    "reuse",
    "start",
    "detail",
    "checkOutputs",
    "auditOutputs",
    "pause",
    "resume",
    "limits",
    "retry",
    "stop",
    "dismiss",
  ]),
  project: Schema.optionalKey(text(160)),
  paths:Schema.optionalKey(Schema.Array(text(400)).check(Schema.isMaxLength(100))),
  method: Schema.optionalKey(
    Schema.Struct({
      name: text(100),
      instruction: text(8000),
      criteria: text(3000),
      context: text(1000),
    }),
  ),
  decision: Schema.optionalKey(text(64)),
  spec: Schema.optionalKey(spec),
  key: Schema.optionalKey(text(64)),
  id: Schema.optionalKey(text(100)),
  revision: Schema.optionalKey(Schema.Number),
  index: Schema.optionalKey(Schema.Number),
  limits: Schema.optionalKey(Schema.Struct(limits)),
  acceptChange: Schema.optionalKey(Schema.Boolean),
});
const reply = (data: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(data, { status, headers: { "cache-control": "no-store" } });
const failure = (error: string) => reply({ error }, 409);

export async function controlOperation(op: Operation, input: typeof request.Type, now: number) {
  if (input.revision !== op.revision) return "The operation changed. Review the latest state.";
  if (op.stopped && input.action !== "stop") return "This operation was stopped.";
  const summary = operationSummary(op, now);
  if (summary.end && input.action !== "retry" && input.action !== "dismiss")
    return "This operation has settled.";
  switch (input.action) {
    case "expand":
      if (!summary.sampleReady || op.paused || op.hold || summary.active || summary.blocked)
        return "Check the verified sample and resolve any holds first.";
      op.expanded = true;
      break;
    case "pause":
      op.paused = true;
      break;
    case "resume":
      op.paused = false;
      break;
    case "stop":
      op.stopped = true;
      op.paused = false;
      op.hold = "";
      for (const item of op.items) {
        if (item.phase === "done") continue;
        if (running(item) && !item.attention) continue;
        item.phase = "stopped";
        item.ended = now;
        item.attention = false;
      }
      break;
    case "limits":
      if (!input.limits || !validLimits(input.limits)) return "Review the operation limits.";
      op.spec = { ...op.spec, ...input.limits };
      op.hold = "";
      break;
    case "dismiss":
    case "retry": {
      const item = op.items[input.index ?? -1];
      if (!item || item.phase !== "blocked") return "Only blocked items can be resolved.";
      if (input.action === "dismiss") {
        if (op.spec.experience && !op.expanded && op.items.length > 1 && item.index === 0)
          return "Retry the sample or stop this operation.";
        item.phase = "stopped";
        item.ended = now;
        break;
      }
      if (item.attempts.length >= 32)
        return "Attempt history full. Inspect the result before creating a new operation.";
      if (op.stamp !== (await workspaceStamp(op.root)))
        return "Restore the original checkout before retrying.";
      if (item.output) {
        const current = (await fingerprints(op.root, [item.output]))[0];
        if (!current || current === "unknown" || current !== (item.pending ?? item.baseline))
          return "The file changed again. Restore the reviewed file before retrying.";
        if (item.pending !== undefined && !input.acceptChange)
          return "Inspect the changed file and explicitly accept the new baseline.";
        const map=await projectMap(op.root);
        if(map.stamp!==op.stamp)return map.unavailable??"Checkout changed. Refresh before retrying.";
        item.sources=batchSources(map,op.spec,item.item,item.output);
        item.baseline = current;
      }
      item.phase =
        item.attempts.at(-1)?.review && !item.pending && !item.note.startsWith("Changes:")
          ? "review"
          : "queued";
      delete item.ended;
      delete op.checkedOutputsAt;
      item.proof="";
      delete item.pending;
      item.next = 0;
      item.attention = false;
      op.hold = "";
      break;
    }
    default:
      return "Unknown operation control.";
  }
  return null;
}
const prepare = (root: string, spec: OperationSpec, now: number) =>
  Effect.tryPromise({
    try: () => prepareOperation(root, spec, now, roster()),
    catch: (e) =>
      e instanceof Error && !Reflect.has(e, "code")
        ? e.message
        : "Unable to inspect this project folder.",
  });
export const operationRoute = HttpRouter.add(
  "POST",
  "/api/rag/operations",
  Effect.andThen(
    authenticateRawRouteWithScope(AuthOrchestrationOperateScope, true),
    Effect.gen(function* () {
      if (!macResources) return HttpServerResponse.empty({ status: 404 });
      const input = yield* HttpServerRequest.schemaBodyJson(request);
      const db = yield* SqlClient.SqlClient;
      yield* initOperations(db);
      const now = yield* Clock.currentTimeMillis;
      if (input.action === "list") return reply({ rows: yield* listOperations(db), now });
      if (input.action === "methods" && input.project)
        return reply({ methods: yield* experiences(db, input.project, now) });
      const planning =
        input.action === "reuse" || input.action === "preview" || input.action === "start";
      const op = !planning && input.id ? yield* readOperation(db, input.id) : null;
      const project = input.action==="impact"?input.project:planning ? input.spec?.project : op?.spec.project;
      if (!project) return failure("Select an operation or active project.");
      const [visible] = yield* db<{
        workspace_root: string;
      }>`SELECT workspace_root FROM projection_projects WHERE project_id=${project} AND deleted_at IS NULL AND archived_at IS NULL`;
      if (!visible) return failure("Project unavailable.");
      if(input.action==="impact"){
        const paths=input.paths??[];
        if(paths.some(path=>!permitted(path)))return failure("Use project-relative paths without hidden folders or parent traversal.");
        const map=yield* Effect.promise(()=>projectMap(visible.workspace_root));
        return reply(yield* previewImpact(db,project,map,paths));
      }
      if (planning && input.spec) {
        const result = yield* prepare(visible.workspace_root, input.spec, now).pipe(Effect.result);
        if (result._tag === "Failure") return failure(result.failure);
        const { op: created, preview, map } = result.success;
        const ref = created.spec.experience;
        const method = ref ? (yield* experiences(db, project, now, ref, created.spec))[0] : undefined;
        if (ref && (!method || !created.spec.reviewer))
          return failure("Review the latest shared method, local restrictions and independent reviewer.");
        if (input.action === "preview")
          return reply({
            ...preview,
            ...(map?{impact:yield* previewImpact(db,project,map,preview.outputs,created)}:{}),
            duplicate: yield* matchingRun(db, created),
            conflict: method?.conflict,
          });
        if (method) created.benchmark = yield* localBenchmark(db, created, method);
        if (input.key !== preview.key)
          return failure("Items, permissions, inputs or outputs changed. Preview the operation again.");
        if (input.action === "reuse") {
          const prior = yield* matchingRun(db, created);
          if (!prior || prior.id !== input.id)
            return failure("The prior report changed. Preview the batch again.");
          yield* db`INSERT OR IGNORE INTO mac_reused_reports(source,reused) VALUES(${prior.id},${now})`;
          return reply({ id: prior.id });
        }
        if (!(yield* insertOperation(db, created)))
          return failure("This project already has an open operation.");
        return reply({ id: created.id });
      }
      if (!op) return failure("Operation unavailable.");
      if (input.action === "sharing") return reply(yield* reviewExperience(db, op));
      if (
        input.action === "publish" &&
        input.project &&
        input.method &&
        input.revision === op.revision
      ) {
        const issue = yield* publishExperience(
          db,
          op,
          input.project,
          input.method,
          input.decision ?? "",
          now,
          input.key,
        );
        return issue ? failure(issue) : reply({ ok: true });
      }
      if (input.action === "withdraw" && input.key)
        return (yield* revokeExperience(db, op.id, input.key))
          ? reply({ ok: true })
          : failure("Sharing changed. Refresh and try again.");
      if (
        input.action === "expand" &&
        op.spec.experience &&
        !(yield* experiences(db, project, now, op.spec.experience, op.spec)).length
      )
        return failure("The shared method changed. Review it before starting again.");
      if(input.action==="auditOutputs"){
        if(input.revision!==op.revision||op.stopped||!operationSummary(op,now).end||visible.workspace_root!==op.root||
          (yield* Effect.promise(()=>workspaceStamp(op.root)))!==op.stamp)
          return failure("Refresh the settled batch and confirm its original workspace.");
        const files=auditItems(op);
        if(!files.length)return failure("No saved outputs to compare.");
        if(!(yield* Effect.promise(()=>auditBatch(op,files,now))))return failure("Check the original workspace and drive before retrying.");
        if(!(yield* saveOperation(db,op,now)))return failure("Batch changed during the audit. Refresh to recheck.");
        return reply({id:op.id});
      }
      if (input.action === "checkOutputs") {
        if (
          input.revision !== op.revision ||
          visible.workspace_root !== op.root ||
          (yield* Effect.promise(() => workspaceStamp(op.root))) !== op.stamp
        )
          return failure("The project or operation changed. Refresh the report.");
        const files = op.items.filter((i) => i.phase === "done" && i.output);
        if (!files.length) return failure("No completed outputs to check yet.");
        const map=yield* Effect.promise(()=>projectMap(op.root));
        if(map.stamp!==op.stamp)return failure(map.unavailable??"Checkout changed during verification.");
        const checked=yield* Effect.promise(()=>inspectOutputs(op.root,map,files));
        const values=checked.map(r=>r.value);
        if (
          (yield* Effect.promise(() => workspaceStamp(op.root))) !== op.stamp ||
          (yield* readOperation(db, op.id))?.revision !== op.revision
        )
          return failure("Work changed while checking. Refresh before using this report.");
        const missing = values.filter((v) => v === "absent").length;
        const unknown = files.filter(
          (f, i) => values[i] !== "absent" && (!recorded(values[i]) || !recorded(f.baseline)),
        ).length;
        const matched = files.filter(
          (_, i) => checked[i]?.valid,
        ).length;
        return reply({
          matched,
          missing,
          unknown,
          changed: files.length - matched - missing - unknown,
          checked: now,
        });
      }
      if (input.action === "detail")
        return reply({
          summary: operationSummary(op, now),
          spec: op.spec,
          items: op.items,
          reusedAt: (yield* db<{
            reused: number;
          }>`SELECT reused FROM mac_reused_reports WHERE source=${op.id}`)[0]?.reused,
          benchmark: op.benchmark,
        });
      const issue = yield* Effect.promise(() => controlOperation(op, input, now));
      if (issue) return failure(issue);
      if (!(yield* saveOperation(db, op, now)))
        return failure("Another operation or update took priority. Refresh and try again.");
      return reply({ id: op.id });
    }).pipe(
      Effect.orElseSucceed(() =>
        failure("Unable to process this operation. Review the inputs and try again."),
      ),
    ),
  ),
);
