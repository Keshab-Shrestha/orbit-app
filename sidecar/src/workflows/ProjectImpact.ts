import { GoalPortion } from "@orbit/contracts";
import type { Operation, OperationItem } from "@orbit/shared/operation";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  impact,
  projectMap,
  teamSources,
  type Claim,
  type ProjectMap,
} from "../goals/ProjectMap.ts";
import { inspectOutputs } from "../goals/ProjectAudit.ts";
import { workspaceStamp } from "../goals/WorkspaceContinuity.ts";
import type { DB } from "./OperationStore.ts";

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(GoalPortion)));
const operation = (value: string): Operation => JSON.parse(value);
export const previewImpact = Effect.fn("project.impact")(function* (
  db: DB,
  project: string,
  map: ProjectMap,
  edits: readonly string[],
  plan?: Operation,
) {
  const claims: Claim[] = [];
  if (map.unavailable) return impact(map, [], claims);
  const goals = yield* db<{
    portions: string;
    goal_task_id: string;
  }>`SELECT g.portions,g.goal_task_id FROM goals g
    JOIN orchestration_v2_projection_threads t ON t.thread_id=g.manager_thread_id
    WHERE t.project_id=${project} AND t.deleted_at IS NULL AND t.archived_at IS NULL
      AND json_extract(t.payload_json,'$.guestShare') IS NULL AND g.status IN ('approved','proposed')
    ORDER BY EXISTS(SELECT 1 FROM json_each(g.portions) p WHERE json_extract(p.value,'$.dispatchState') IN ('running','needs_attention')) DESC,g.updated_at DESC LIMIT 41`;
  let limited = goals.length > 40;
  for (const row of goals.slice(0, 40)) {
    const parsed = decode(row.portions);
    if (parsed._tag === "None") {
      limited = true;
      continue;
    }
    const parts = parsed.value;
    const names = parts.map((p, i) =>
      p.outputs?.length
        ? p.outputs
        : [p.title + " · #" + (i + 1) + " · " + row.goal_task_id.slice(-6)],
    );
    parts.forEach((part, i) => {
      if (claims.length >= 6000) {
        limited = true;
        return;
      }
      const state = part.execution;
      if ((state?.outputWorkspace ?? state?.workspace ?? map.stamp) !== map.stamp) {
        limited = true;
        return;
      }
      const proofs = state?.sources ?? teamSources(map, part, parts);
      const depends = part.dependsOn?.flatMap((n) => names[n] ?? []) ?? [];
      if (!part.outputs?.length && !depends.length) return;
      names[i]!.forEach((output, n) =>
        claims.push({
          output,
          owner: part.agentName + " · " + part.title,
          active:
            !!part.outputs?.length &&
            !state?.paused &&
            (part.dispatchState === "running" || part.dispatchState === "needs_attention"),
          depends,
          proof: proofs.find((s) => s.output === output),
          digest: state?.fingerprints?.[n],
          stale: !!state?.invalidated?.includes(output),
        }),
      );
    });
  }
  const batches = yield* db<{
    payload: string;
  }>`SELECT payload FROM mac_operations WHERE project=${project} AND json_extract(payload,'$.stamp')=${map.stamp} AND json_extract(payload,'$.spec.output')!='' ORDER BY active DESC,started DESC LIMIT 9`;
  if (batches.length > 8) limited = true;
  for (const op of [
    ...(plan ? [plan] : []),
    ...batches.slice(0, 8).map((r) => operation(r.payload)),
  ]) {
    for (const item of op.items) {
      if (!item.output) continue;
      if (claims.length >= 6000) {
        limited = true;
        break;
      }
      claims.push({
        output: item.output,
        owner: (item.attempts.at(-1)?.name ?? op.spec.name) + " · " + item.item,
        active: item.phase === "working" || item.phase === "reviewing",
        proof: item.sources,
        digest: item.phase === "done" ? item.baseline : undefined,
        stale: item.note.startsWith("Output audit · "),
      });
    }
  }
  const other = yield* db<{
    path: string;
  }>`SELECT f.value path FROM goals g JOIN orchestration_v2_projection_threads t ON g.manager_thread_id=t.thread_id,
    json_each(g.portions) p,json_each(p.value,'$.outputs') f
    WHERE g.status='approved' AND t.project_id!=${project} AND t.archived_at IS NULL AND t.deleted_at IS NULL
    AND json_extract(p.value,'$.execution.workspace')=${map.stamp} AND json_extract(p.value,'$.dispatchState') IN ('running','needs_attention')
    AND coalesce(json_extract(p.value,'$.execution.paused'),0)=0
    UNION SELECT json_extract(i.value,'$.output') path FROM mac_operations m,json_each(m.payload,'$.items') i WHERE m.active=1 AND m.project!=${project}
    AND json_extract(m.payload,'$.stamp')=${map.stamp} AND json_extract(i.value,'$.phase') IN ('working','reviewing')`;
  for (const row of other)
    if (row.path && (map.entries.has(row.path) || edits.includes(row.path)))
      claims.push({ output: row.path, owner: "Another project in this folder", active: true });
  const result = impact(limited ? { ...map, partial: true } : map, edits, claims);
  if (limited) result.truncated = true;
  return result;
});

export const auditItems = (op: Operation) =>
  op.items.filter(
    (i) =>
      i.output &&
      (i.phase === "done" || (i.phase === "blocked" && i.note.startsWith("Output audit · "))),
  );
export async function auditBatch(
  op: Operation,
  files: OperationItem[],
  now: number,
  automatic = false,
) {
  const map = await projectMap(op.root);
  if (map.stamp !== op.stamp) return;
  const results = await inspectOutputs(op.root, map, files);
  if ((await workspaceStamp(op.root)) !== op.stamp) return;
  let changed = false;
  files.forEach((item, i) => {
    const { valid, value, inputs } = results[i]!;
    if (valid) {
      if (item.phase !== "done") changed = true;
      item.phase = "done";
      item.note = "";
      delete item.pending;
    } else {
      const reason = inputs.length
        ? "Changed inputs · " + inputs.slice(0, 4).join(", ")
        : value === "absent"
          ? "Missing file"
          : /^[a-f0-9]{64}$/.test(value)
            ? "File changed"
            : "Could not confirm file";
      const note =
        "Output audit · " +
        reason +
        " · " +
        item.output +
        ". Restore and recheck, or review this item before retrying.";
      if (item.note !== note || item.pending !== value) changed = true;
      item.phase = "blocked";
      item.pending = value;
      item.note = note;
    }
  });
  if (automatic && !changed) return false;
  op.checkedOutputsAt = now;
  return true;
}
