import type { LearningSample } from "@orbit/shared/agentPerformance";
import type { Operation } from "@orbit/shared/operation";
import { draftPrompt, workflowKey, type WorkflowIdea } from "@orbit/shared/workflowPlan";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import { agentOutcomes } from "../agents/AgentEvaluation.ts";
import { digest, initOperations, type DB } from "./OperationStore.ts";

type Example = {
  project: string;
  key: string;
  root: string;
  name: string;
  kind: WorkflowIdea["kind"];
  verified: boolean;
  rejected: boolean;
  corrections: number;
  elapsed: number | null;
  review: number | null;
  tokens: number | null;
  models: string[];
  skills: string[];
  at: number;
  steps: WorkflowIdea["steps"];
};
const normalize = (text: string) =>
  workflowKey(
    text
      .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/gi, " ")
      .replace(/\b\d+(?:[./-]\d+)*\b/g, " ")
      .replace(/^(?:please|can you|could you)\s+/i, ""),
  );
const mean = (list: (number | null)[]) =>
  list.length && list.every((n) => n !== null)
    ? Math.round(list.reduce<number>((s, n) => s + (n ?? 0), 0) / list.length)
    : null;
const distinct = (values: string[]) => [...new Set(values.filter(Boolean))].slice(0, 12);
function summarize(examples: Example[], hidden: Set<string>) {
  const groups = new Map<string, Example[]>();
  for (const row of examples) {
    if (row.key.length < 6 || row.key.split(" ").length < 2) continue;
    const id = digest([row.project, row.kind, row.key]);
    const list = groups.get(id) ?? [];
    if (!list.some((other) => other.root === row.root)) list.push(row);
    groups.set(id, list);
  }
  const ideas: WorkflowIdea[] = [];
  for (const [id, list] of groups) {
    const good = list.filter((e) => e.verified && !e.rejected).sort((a, b) => b.at - a.at);
    if (good.length < 2) continue;
    const newest = good[0]!;
    ideas.push({
      id,
      project: newest.project,
      kind: newest.kind,
      name: newest.name.slice(0, 150),
      steps: newest.steps,
      version: digest(
        list.map((r) => [r.root, r.at, r.verified, r.rejected, r.corrections, r.steps]),
      ),
      dismissed: hidden.has(id),
      count: good.length,
      rejected: list.filter((e) => e.rejected).length,
      corrections: good.reduce((a, e) => a + e.corrections, 0),
      elapsed: mean(good.map((e) => e.elapsed)),
      tokens: mean(good.map((e) => e.tokens)),
      review: mean(good.map((e) => e.review)),
      recent: good.slice(0, 4).map((e) => e.at),
      skills: distinct(good.flatMap((e) => e.skills)),
      models: distinct(good.flatMap((e) => e.models)),
    });
  }
  return ideas.sort((a, b) => b.count - a.count || b.recent[0]! - a.recent[0]!).slice(0, 40);
}
const decode = (s: string): Operation => JSON.parse(s);
export const initDiscovery = Effect.fn("workflow.discovery.init")(function* (db: DB) {
  yield* db`CREATE TABLE IF NOT EXISTS mac_workflow_consent (project TEXT NOT NULL,run TEXT NOT NULL,step INTEGER NOT NULL,signature TEXT NOT NULL,created INTEGER NOT NULL,decision INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(project,run,step))`;
  yield* db`CREATE TABLE IF NOT EXISTS mac_workflow_choices (project TEXT NOT NULL,idea TEXT NOT NULL,PRIMARY KEY(project,idea))`;
  yield* db`CREATE TABLE IF NOT EXISTS mac_workflow_pilots (id TEXT PRIMARY KEY, project TEXT NOT NULL,idea TEXT NOT NULL, version TEXT NOT NULL, signature TEXT NOT NULL,config TEXT NOT NULL,baseline TEXT NOT NULL, manual REAL, effort REAL, created INTEGER NOT NULL, finished INTEGER,passed INTEGER NOT NULL DEFAULT 0,accepted INTEGER NOT NULL DEFAULT 0)`;
});
export const discover = Effect.fn("workflow.discovery")(function* (db: DB) {
  yield* initOperations(db);
  const now = yield* Clock.currentTimeMillis;
  const rows: LearningSample[] = [];
  const meta = new Map<string, { title: string; review: number | null }>();
  yield* agentOutcomes(db, null, rows, undefined, meta);
  const examples: Example[] = [];
  const families = new Map<string, LearningSample[]>();
  for (const row of rows) {
    if (!meta.has(row.task)) continue;
    const key = row.project + "/" + row.root;
    const family = families.get(key) ?? [];
    family.push(row);
    families.set(key, family);
  }
  for (const family of families.values()) {
    family.sort((a, b) => a.started - b.started);
    const leaves = family.length > 1 ? family.filter((r) => r.task !== r.root) : family;
    if (!leaves.length || leaves.length > 8) continue;
    const first = leaves[0]!;
    const titles = leaves.map((r) => meta.get(r.task)!.title.trim());
    const end = Math.max(...leaves.map((r) => r.ended));
    examples.push({
      project: first.project,
      root: first.root,
      key: titles.map(normalize).join(" / "),
      kind: "team",
      name: titles[0]!,
      verified: leaves.every((r) => r.approved && r.verified),
      rejected: family.some((r) => r.failed || !r.approved),
      corrections: leaves.some((r) => r.intervention || !r.first) ? 1 : 0,
      at: end,
      elapsed: end - first.started,
      review: meta.get(leaves.find((r) => r.ended === end)!.task)!.review,
      tokens: leaves.every((r) => r.tokens !== null)
        ? leaves.reduce((s, r) => s + r.tokens!, 0)
        : null,
      models: leaves.map((r) => r.instance + " · " + r.model),
      skills: leaves.flatMap((r) => r.skills.map((s) => s.id)),
      steps: leaves.map((r, i) => ({
        agentId: r.agent,
        prompt:
          draftPrompt(titles[i]!) +
          (r.recipe
            ? "\nOrbit check: Confirm the result against " + r.recipe + " when permitted."
            : ""),
      })),
    });
  }
  const batches = yield* db<{
    id: string;
  }>`SELECT m.id FROM mac_operations m JOIN projection_projects p ON p.project_id=m.project WHERE p.archived_at IS NULL AND p.deleted_at IS NULL AND m.active=0 AND m.started>=${now - 30 * 86400000} AND json_extract(m.payload,'$.stopped')=0 AND p.workspace_root=json_extract(m.payload,'$.root') ORDER BY m.started DESC LIMIT 80`;
  for (const row of batches) {
    const [brief] = yield* db<{ payload: string }>`SELECT json_object('id',m.id,'started',m.started,
      'spec',json_remove(json_extract(m.payload,'$.spec'),'$.items'),
      'items',(SELECT json_group_array(json_object('phase',json_extract(i.value,'$.phase'),
        'proof',length(json_extract(i.value,'$.proof')),'answer',length(json_extract(i.value,'$.answer')),
        'attempts',(SELECT json_group_array(json_object('started',json_extract(a.value,'$.started'),
          'finished',json_extract(a.value,'$.finished'),'tokens',json_extract(a.value,'$.tokens'),
          'review',json_extract(a.value,'$.review'),'model',json_extract(a.value,'$.model')))
          FROM json_each(i.value,'$.attempts') a))) FROM json_each(m.payload,'$.items') i)) payload
      FROM mac_operations m WHERE id=${row.id} AND active=0`;
    if (!brief) continue;
    const op = decode(brief.payload),
      s = op.spec;
    if (s.experience || !s.reviewer || !op.items.length) continue;
    const attempts = op.items.flatMap((i) => i.attempts);
    const reviews = attempts.filter((a) => a.review);
    const verified = op.items.every((i) => i.phase === "done" && !!i.proof && !!i.answer);
    const end = Math.max(...attempts.map((a) => a.finished ?? 0), op.started);
    examples.push({
      project: s.project,
      root: op.id,
      name: s.name,
      kind: "batch",
      key: normalize(s.instruction) + " / " + normalize(s.criteria) + " / " + s.output,
      verified,
      rejected: !verified,
      at: end,
      elapsed: Math.round((end - op.started) / op.items.length),
      corrections: op.items.some((i) => i.attempts.length > 2) ? 1 : 0,
      review: reviews.every((a) => a.finished)
        ? Math.round(reviews.reduce((sum, a) => sum + a.finished! - a.started, 0) / op.items.length)
        : null,
      tokens: attempts.every((a) => a.tokens != null)
        ? Math.round(attempts.reduce((sum, a) => sum + a.tokens!, 0) / op.items.length)
        : null,
      models: attempts.map((a) => a.model ?? ""),
      skills: [],
      steps: [
        {
          agentId: s.workers[0]!,
          prompt:
            s.instruction +
            "\nItem: {item}" +
            (s.output ? "\nOrbit output: " + s.output : "") +
            "\nOrbit check: " +
            s.criteria,
        },
        {
          agentId: s.reviewer,
          prompt:
            "Independently review the result for {item}. Report any exceptions. Do not edit files.\nOrbit check: " +
            s.criteria,
        },
      ],
    });
  }
  const hidden = yield* db<{ idea: string }>`SELECT idea FROM mac_workflow_choices`;
  return summarize(examples, new Set(hidden.map((row) => row.idea)));
});
