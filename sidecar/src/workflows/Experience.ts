import * as Effect from "effect/Effect";
import {
  operationSummary,
  type Experience,
  type ExperienceRef,
  type Method,
  type Operation,
} from "@orbit/shared/operation";
import { briefingDecisions, initialize, sensitive } from "../rag/continuity.ts";
import { workspaceStamp } from "../goals/WorkspaceContinuity.ts";
import { projectMap, staleInputs } from "../goals/ProjectMap.ts";
import { fingerprints, recorded } from "../goals/ProjectAudit.ts";
import { methodRules, stageFor } from "./MethodRules.ts";
import type { OperationSpec, OperationSummary } from "@orbit/shared/operation";
import { digest, readOperation, type DB } from "./OperationStore.ts";

type RecordData = { method: Experience; revision: number; stamp: string; decision: string; rules?: string };
type Row = { id: string; source: string; destination: string; payload: string; reason: string };
const encode = (value: unknown) => JSON.stringify(value);
const decode = (row: Row): RecordData => JSON.parse(row.payload);
const expires = 90 * 86400000;
const normalize = (v: string) => v.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
const privateValue = (v: string) =>
  sensitive(v) ||
  /(?:https?:|www\.|[\w.+-]+@[\w.-]+|[\\/]|[\w-]{32,}|[\x00-\x08\x0b-\x1f]|\b(?:password|token|credentials?|secret|key)\s*[:=])/iu.test(
    v.normalize("NFKC"),
  );
const project = Effect.fn("experience.project")(function* (db: DB, id: string) {
  const [p] = yield* db<{
    title: string;
    root: string;
  }>`SELECT title,workspace_root root FROM projection_projects WHERE project_id=${id} AND deleted_at IS NULL AND archived_at IS NULL`;
  return p;
});
export function verifiedSource(op: Operation) {
  return (
    !op.spec.experience &&
    !op.stopped &&
    !!op.spec.reviewer &&
    op.items.length > 0 &&
    op.items.every(
      (i) =>
        i.phase === "done" &&
        !!i.proof &&
        i.attempts.at(-1)?.review &&
        i.attempts.at(-1)?.agent === op.spec.reviewer &&
        !!i.attempts.findLast((a) => !a.review && !a.note && a.finished),
    )
  );
}
const containsLocal = (value: string, op: Operation, title: string) => {
  const text = normalize(value);
  return [title, op.spec.project, op.spec.folder, ...op.items.map((i) => i.item)].some(
    (v) => v.trim().length >= 3 && text.includes(normalize(v)),
  );
};
export function shareDraft(op: Operation, _title: string): Method {
  const [label, , action, check] = stageFor(op.spec.instruction);
  return {
    name: label + " and verify each item",
    instruction: action + " for {item}. Follow this project's instructions.",
    criteria: check + ". Require independent review.",
    context: "",
  };
}
const choices = Effect.fn("experience.decisions")(function* (db: DB, source: string) {
  yield* initialize(db);
  const rows = yield* briefingDecisions(db, source, true);
  return rows
    .filter((r) => !privateValue(r.text))
    .map((r) => ({ key: digest([r.id, r.version, r.text]), text: r.text.slice(0, 500) }));
});
const evidence = Effect.fn("experience.evidence")(function* (
  db: DB,
  op: Operation,
  destination: string,
  decision: string,
) {
  const source = yield* project(db, op.spec.project);
  const target = yield* project(db, destination);
  if (
    !source ||
    !target ||
    destination === op.spec.project ||
    source.root !== op.root ||
    !verifiedSource(op)
  )
    return;
  if ((yield* methodRules(db,op.spec.project,source.root)).issue([],false,false)) return;
  const stamp = yield* Effect.promise(() => workspaceStamp(target.root));
  if (
    !stamp ||
    stamp === op.stamp ||
    op.stamp !== (yield* Effect.promise(() => workspaceStamp(op.root)))
  )
    return;
  if (decision && !(yield* choices(db, op.spec.project)).some((r) => r.key === decision)) return;
  if (op.spec.output) {
    if(op.items.some(i=>i.sources)){
      const map=yield* Effect.promise(()=>projectMap(op.root));
      if(map.stamp!==op.stamp||op.items.some(i=>staleInputs(map,i.sources).length))return;
    }
    const values = yield* Effect.promise(() =>
      fingerprints(
        op.root,
        op.items.map((i) => i.output),
      ),
    );
    if (values.some((v, i) => !recorded(v) || op.items[i]?.baseline !== v)) return;
  }
  return { stamp, title: source.title, root: target.root };
});
export const reviewExperience = Effect.fn("experience.review")(function* (db: DB, op: Operation) {
  const p = yield* project(db, op.spec.project);
  if (!p || !verifiedSource(op)) return;
  const rows = yield* db<
    Row & { uses: number }
  >`SELECT e.*, (SELECT count(*) FROM mac_operations m WHERE m.project=e.destination AND json_extract(m.summary,'$.experience.id')=e.id) uses FROM mac_experience e WHERE source=${op.id}`;
  return {
    draft: shareDraft(op, p.title),
    decisions: yield* choices(db, op.spec.project),
    links: rows.map((r) => {
      const { method } = decode(r);
      return {
        id: r.id,
        destination: r.destination,
        reason: r.reason,
        name: method.name,
        uses: r.uses,
        approved: method.approved,
      };
    }),
  };
});
export const publishExperience = Effect.fn("experience.publish")(function* (
  db: DB,
  op: Operation,
  destination: string,
  fields: Method,
  decision: string,
  now: number,
  replace = "",
) {
  const check = yield* evidence(db, op, destination, decision);
  if (!check) return "Check both projects, the decision and all verified outputs before sharing.";
  if (sensitive([op.spec.instruction, op.spec.name, op.spec.criteria].join("\n")))
    return "This source was marked private or contains sensitive information.";
  if (
    fields.instruction.length + fields.context.length + 2 > 8000 ||
    !fields.name.trim() ||
    !fields.instruction.trim() ||
    !fields.criteria.trim() ||
    Object.values(fields).some((v) => privateValue(v) || containsLocal(v, op, check.title))
  )
    return "Use general instructions. Remove project names, items, paths, links and private information.";
  const rules = yield* methodRules(db,destination,check.root);
  const restriction = rules.issue([fields.instruction,fields.criteria,fields.context],false,true);
  if (restriction) return restriction;
  const original = [op.spec.instruction,op.spec.criteria,...(yield* choices(db,op.spec.project)).map(d=>d.text)]
    .flatMap(v=>v.split(/\r?\n/)).map(normalize).filter(v=>v.length>=8);
  const safeDraft=shareDraft(op,check.title);
  if (Object.values(fields).some(v=>!Object.values(safeDraft).includes(v) && original.some(line=>normalize(v).includes(line))))
    return "Rewrite the procedure in general terms. Keep the original instructions and decision text in this project.";
  const stats = operationSummary(op, now);
  const workers = new Map<string, number>(),
    models = new Map<string, number>();
  for (const item of op.items) {
    const attempt = item.attempts.findLast((a) => !a.review && !a.note && a.finished)!;
    workers.set(attempt.agent, (workers.get(attempt.agent) ?? 0) + 1);
    if (
      attempt.model &&
      /^[a-zA-Z0-9._:-]{1,100}$/.test(attempt.model) &&
      !sensitive(attempt.model)
    )
      models.set(attempt.model, (models.get(attempt.model) ?? 0) + 1);
  }
  const rank = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const id = digest([op.id, destination, now, fields, decision, replace]);
  const method: Experience = {
    ...fields,
    id,
    source: op.id,
    project: op.spec.project,
    destination,
    approved: now,
    verified: stats.verified,
    workers: rank(workers),
    reviewer: op.spec.reviewer,
    models: rank(models).slice(0, 3),
    tokens: stats.unknown ? null : stats.tokens,
    elapsed: stats.elapsed,
    conflict: false,
    version: id,
  };
  const data: RecordData = { method, revision: op.revision, stamp: check.stamp, decision, rules: rules.version };
  const saved = replace
    ? yield* db`UPDATE mac_experience SET id=${id},payload=${encode(data)},checked=${now},reason='' WHERE source=${op.id} AND destination=${destination} AND id=${replace} RETURNING id`
    : yield* db`INSERT OR IGNORE INTO mac_experience(id,source,destination,payload,checked) VALUES(${id},${op.id},${destination},${encode(data)},${now}) RETURNING id`;
  return saved.length ? null : "Sharing changed. Refresh this report before approving.";
});
export const revokeExperience = Effect.fn("experience.revoke")(function* (
  db: DB,
  source: string,
  id: string,
) {
  return (
    (yield* db`DELETE FROM mac_experience WHERE source=${source} AND id=${id} RETURNING id`)
      .length > 0
  );
});
const inspectLink = Effect.fn("experience.inspect")(function* (db: DB, row: Row, now: number) {
  if (row.reason) return false;
  const { method, stamp, revision, decision } = decode(row);
  const op = yield* readOperation(db, row.source);
  const expired = now - method.approved >= expires;
  const valid =
    !expired &&
    op &&
    op.revision === revision &&
    (yield* evidence(db, op, row.destination, decision))?.stamp === stamp;
  const reason = valid
    ? ""
    : expired
      ? "90 days since approval. Check the method again."
      : "Workspace, decision or verified evidence changed or is unavailable.";
  const updated =
    yield* db`UPDATE mac_experience SET checked=${now},reason=${reason} WHERE id=${row.id} AND reason='' RETURNING id`;
  return !reason && updated.length > 0;
});
export const auditExperience = Effect.fn("experience.audit")(function* (db: DB, now: number) {
  const rows =
    yield* db<Row>`SELECT * FROM mac_experience WHERE reason='' AND checked<=${now - 60000} ORDER BY checked LIMIT 2`;
  for (const row of rows) yield* inspectLink(db, row, now);
});
const readSummary=(text:string):OperationSummary=>JSON.parse(text);
export const localBenchmark = Effect.fn("experience.baseline")(function*(db:DB,op:Operation,method:Experience){
  const rows=yield* db<{summary:string;instruction:string}>`SELECT summary,json_extract(payload,'$.spec.instruction') instruction FROM mac_operations
    WHERE project=${op.spec.project} AND active=0 AND started>=${method.approved-expires}
    AND json_extract(summary,'$.end')<=${method.approved} AND json_extract(summary,'$.experience') IS NULL
    AND json_extract(payload,'$.stamp')=${op.stamp} AND json_extract(payload,'$.spec.reviewer')<>''
    AND (json_extract(payload,'$.spec.output')<>'')=${op.spec.output?1:0} ORDER BY started DESC LIMIT 100`;
  const label=stageFor(op.spec.instruction)[0];
  const prior=rows.filter(r=>stageFor(r.instruction)[0]===label).map(r=>readSummary(r.summary)).filter(s=>!s.stopped).slice(0,20);
  const good=prior.filter(s=>s.verified===s.total);
  const sum=(rows:OperationSummary[],key:"total"|"verified"|"elapsed"|"tokens"|"retries"|"blocked")=>rows.reduce((n,s)=>n+s[key],0);
  return {verified:sum(good,"verified"),elapsed:sum(good,"elapsed"),
    tokens:good.some(s=>s.unknown)?null:sum(good,"tokens"),
    local:{runs:prior.length,total:sum(prior,"total"),verified:sum(prior,"verified"),retries:sum(prior,"retries"),blocked:sum(prior,"blocked")}};
});
export const experiences = Effect.fn("experience.list")(function* (
  db: DB,
  destination: string,
  now: number,
  ref?: ExperienceRef,
  spec?: OperationSpec,
) {
  const rows =
    yield* db<Row>`SELECT e.* FROM mac_experience e JOIN mac_operations m ON m.id=e.source JOIN projection_projects p ON p.project_id=m.project JOIN projection_projects t ON t.project_id=e.destination WHERE e.destination=${destination} AND e.reason='' AND p.deleted_at IS NULL AND p.archived_at IS NULL AND t.deleted_at IS NULL AND t.archived_at IS NULL ORDER BY e.id`;
  const available: Experience[] = [];
  for (const row of rows) {
    if ((!ref || row.id === ref.id) && !(yield* inspectLink(db, row, now))) continue;
    available.push(decode(row).method);
  }
  if (!available.length) return [];
  const target = yield* project(db,destination);
  if(!target)return [];
  const rules=yield* methodRules(db,destination,target.root);
  const result: Experience[] = [];
  for (const method of available) {
    if (ref && ref.id !== method.id) continue;
    const conflicts = available.filter(
      (m) =>
        m.id !== method.id &&
        normalize(m.name) === normalize(method.name) &&
        (normalize(m.criteria) !== normalize(method.criteria) ||
          normalize(m.context) !== normalize(method.context) ||
          normalize(m.instruction) !== normalize(method.instruction)),
    );
    const version = digest([method.id, conflicts.map((m) => m.id)]);
    const issued = decode(rows.find(r=>r.id===method.id)!).rules;
    const restriction = rules.issue([method.instruction, method.criteria, method.context],false,true)
      || (spec && rules.issue([spec.instruction,spec.criteria],!!spec.output,true))
      || (issued && issued!==rules.version ? "Destination rules changed. Review approval in the source project." : "");
    if (!ref || (ref.version === version && !restriction))
      result.push({ ...method, version, conflict: !!conflicts.length, ...(restriction ? {restriction} : {}) });
  }
  return result;
});
export const matchingRun = Effect.fn("experience.duplicate")(function* (db: DB, op: Operation) {
  const [row] = yield* db<{
    id: string;
    name: string;
  }>`SELECT id,json_extract(summary,'$.name') name FROM mac_operations WHERE project=${op.spec.project} AND active=0 AND json_extract(summary,'$.verified')=${op.items.length} AND json_extract(summary,'$.total')=${op.items.length}
 AND json_extract(payload,'$.stamp')=${op.stamp} AND json_extract(payload,'$.spec.instruction')=${op.spec.instruction}
 AND json_extract(payload,'$.spec.criteria')=${op.spec.criteria} AND json_extract(payload,'$.spec.output')=${op.spec.output}
 AND (SELECT json_group_array(json_extract(value,'$.item')) FROM json_each(payload,'$.items'))=${encode(op.items.map((i) => i.item))} ORDER BY started DESC LIMIT 1`;
  if (!row) return;
  if (op.spec.output) {
    const previous = yield* readOperation(db, row.id);
    if (
      !previous ||
      previous.items.some(
        (item, index) => !recorded(item.baseline) || item.baseline !== op.items[index]?.baseline ||
          encode(item.sources??null)!==encode(op.items[index]?.sources??null),
      )
    )
      return;
  }
  return row;
});
