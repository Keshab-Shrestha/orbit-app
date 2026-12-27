// @effect-diagnostics nodeBuiltinImport:off -- Read-only SQLite store and stable SHA-256 suggestion keys.
import { workflowKey, planText } from "@orbit/shared/workflowPlan";
import * as DateTime from "effect/DateTime";
import type { PersonalHint, BriefingTopic, BriefingSource } from "@orbit/contracts";
import type { LearningReview } from "@orbit/shared/agentPerformance";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { sensitive } from "../rag/continuity.ts";

export const day = 86400000;
export const digest = (values: unknown[]) =>
  createHash("sha256").update(JSON.stringify(values)).digest("hex");
export function hint(
  topic: BriefingTopic,
  project: string | null,
  source: BriefingSource,
  title: string,
  why: string,
  weight: number,
  revision: string,
): PersonalHint {
  return { id: digest([topic, source, revision]), topic, project, source, title, why, weight };
}
export const clean = (title: string) =>
  !title || sensitive(title) ? "" : title.replace(/\s+/g, " ").trim().slice(0, 100);
export function calendarDays(iso: string, now: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const at = Date.parse(iso + "T00:00:00Z");
  if (!Number.isFinite(at) || DateTime.formatIsoDateUtc(DateTime.makeUnsafe(at)) !== iso)
    return null;
  const local = DateTime.toDateUtc(DateTime.makeUnsafe(now));
  return (at - Date.UTC(local.getFullYear(), local.getMonth(), local.getDate())) / day;
}
export function dated(
  iso: string,
  now: number,
  project: string | null,
  source: BriefingSource,
  title: string,
  revision: string,
) {
  const n = calendarDays(iso, now);
  if (n === null || n > 7 || n < -7) return [];
  const when = n === 0 ? "Today" : n === 1 ? "Tomorrow" : n < 0 ? "Date passed" : iso;
  return [
    hint(
      "Deadline",
      project,
      source,
      when + " · " + title,
      (source.kind === "thread" ? "A saved decision or next step" : "An open Board task") +
        " lists " +
        iso +
        ". Check the source for any changes.",
      n === 0 ? 99 : n === 1 ? 96 : n < 0 ? 91 : 80 - n,
      revision + "|" + iso,
    ),
  ];
}
type Board = { id: string; title: string; state: string; updated_at: number; labels: string };
type Run = {
  id: string;
  owner: string;
  name: string;
  project: string | null;
  started_at: number;
  result: string;
  duration_ms: number | null;
};
export function localSources(home: string, now: number) {
  const db = new DatabaseSync(join(home, "orbit.sqlite"), { readOnly: true });
  try {
    const tasks = db
      .prepare(
        `SELECT id,title,state,updated_at,labels FROM tasks
     WHERE state IN ('queued','held','running','needs-you') AND (labels LIKE '%due:%' OR (parent_id IS NULL AND state IN ('queued','held') AND updated_at>=?))
     ORDER BY (labels LIKE '%due:%') DESC,updated_at DESC LIMIT 500`,
      )
      .all(now - 30 * day) as Board[];
    const runs = db
      .prepare(
        `WITH history AS (
    SELECT r.id,coalesce(r.workflow_id,r.routine_id) AS owner,coalesce(w.name,q.name) AS name,w.project_id AS project,
    r.started_at,r.result,r.duration_ms,row_number() OVER(PARTITION BY r.workflow_id,r.routine_id ORDER BY r.started_at DESC,r.rowid DESC) AS pos
    FROM automation_runs r LEFT JOIN workflows w ON w.id=r.workflow_id LEFT JOIN routines q ON q.id=r.routine_id
    WHERE (w.enabled=1 OR q.paused=0) AND r.started_at>=?)
    SELECT * FROM history WHERE pos<=5 ORDER BY started_at DESC LIMIT 500`,
      )
      .all(now - 14 * day) as Run[];
    const decided = new Set(
      db
        .prepare("SELECT DISTINCT e.value AS task FROM improvements i,json_each(i.evidence) e")
        .all()
        .map((r) => String(r.task)),
    );
    const completed = db
      .prepare(
        `SELECT id,title,labels,updated_at AS updated,parent_id AS parent FROM tasks WHERE state='done' AND updated_at>=? ORDER BY updated_at DESC LIMIT 500`,
      )
      .all(now - 30 * day) as Array<
      Pick<Board, "id" | "title" | "labels"> & { parent?: string | null; updated: number }
    >;
    const workflows = db
      .prepare("SELECT project_id AS project,name FROM workflows WHERE project_id IS NOT NULL")
      .all() as { project: string; name: string }[];
    return { tasks, runs, decided, completed, workflows };
  } finally {
    db.close();
  }
}
export function boardHints(tasks: Board[], projects: Map<string, string | null>, now: number) {
  const items: PersonalHint[] = [];
  for (const task of tasks) {
    const title = clean(task.title);
    if (!title || (projects.has(task.id) && !projects.get(task.id))) continue;
    const project = projects.get(task.id) ?? null;
    let labels: string[];
    try {
      labels = JSON.parse(task.labels);
      if (!Array.isArray(labels) || !labels.every((s) => typeof s === "string")) continue;
    } catch {
      continue;
    }
    const dates = labels.filter((s) => s.startsWith("due:"));
    const source = { kind: "task" as const, id: task.id };
    if (dates.length === 1)
      items.push(...dated(dates[0]!.slice(4), now, project, source, title, task.id));
    if (dates.length || labels.some((l) => /^(?:wf:|review-slot:|chat:|step:|verify:)/.test(l)))
      continue;
    const age = Math.floor((now - task.updated_at) / day);
    if (age >= 0 && age < 2 && task.state === "queued" && !labels.includes("from-chat")) {
      items.push({
        ...hint(
          "Plan",
          project,
          source,
          title,
          "Queued on the Board. Review the assignment before starting overlapping work.",
          58,
          String(task.updated_at),
        ),
        stage: "Next",
        updated: task.updated_at,
      });
    }
    if (age >= 2 && age <= 30 && ["queued", "held"].includes(task.state)) {
      items.push(
        hint(
          "Follow-up",
          project,
          source,
          title,
          "Still " +
            task.state +
            " after " +
            age +
            " days without a Board update. Review the task before resuming it.",
          task.state === "held" ? 67 : 56,
          String(task.updated_at),
        ),
      );
    }
  }
  return items;
}
export function automationHints(runs: Run[], now: number) {
  const grouped = new Map<string, Run[]>();
  for (const row of runs) {
    const group = grouped.get(row.owner) ?? [];
    group.push(row);
    grouped.set(row.owner, group);
  }
  const items: PersonalHint[] = [];
  for (const group of grouped.values()) {
    const last = group[0]!;
    if (last.started_at < now - 7 * day || !clean(last.name)) continue;
    let count = 0;
    for (const row of group) {
      if (row.duration_ms === null || row.result !== "failed") break;
      count++;
    }
    if (count >= 2)
      items.push(
        hint(
          "Automation",
          last.project,
          { kind: "workflow", id: last.owner },
          clean(last.name) + " · " + count + " consecutive failures",
          "The latest " +
            count +
            " recorded executions failed. Inspect the run history before retrying.",
          count >= 3 ? 94 : 80,
          last.id,
        ),
      );
  }
  return items;
}

export function learningHints(
  data: LearningReview,
  now: number,
  allowed: Set<string>,
  cross: boolean,
) {
  const recent = data.rows.filter((r) => now - r.ended < 7 * day && r.ended <= now);
  const groups = new Map<string, Set<string>>();
  const items: PersonalHint[] = [];
  for (const row of recent) {
    if (!row.issue) continue;
    const key = JSON.stringify([row.project, row.category, row.issue]);
    const agents = groups.get(key) ?? new Set<string>();
    agents.add(row.agent);
    groups.set(key, agents);
  }
  for (const [key, agents] of groups) {
    const [project, category, issue] = JSON.parse(key) as [string, string, string];
    const examples = recent.filter(
      (r) => r.project === project && r.issue === issue && r.category === category,
    );
    if (agents.size >= 3 && new Set(examples.map((r) => r.root)).size >= 3)
      items.push(
        hint(
          "Learning",
          project,
          { kind: "learning" },
          issue + " · " + agents.size + " agents",
          "The same feedback category appeared across independent tasks in the last week. Review the examples before changing instructions.",
          72,
          key + "|" + examples[0]!.task,
        ),
      );
  }
  for (const pattern of data.patterns) {
    const row = recent.find((r) => pattern.evidence.includes(r.task));
    if (!row) continue;
    items.push(
      hint(
        "Learning",
        row.project,
        { kind: "learning" },
        pattern.positive
          ? "A verification step keeps working"
          : pattern.issue + " · " + pattern.occurrences + " tasks",
        "The learning review found " +
          pattern.occurrences +
          " independent examples in this project. Inspect the evidence before saving a procedure.",
        pattern.positive ? 50 : 61,
        pattern.id,
      ),
    );
  }
  if (!cross) return items;
  for (const row of recent) {
    if (!row.failed || !allowed.has(row.project) || row.category === "other") continue;
    const other = data.rows.find(
      (p) =>
        p.project !== row.project &&
        allowed.has(p.project) &&
        p.agent === row.agent &&
        p.category === row.category &&
        p.first &&
        p.approved &&
        p.verified &&
        !p.issue &&
        p.ended < row.started &&
        p.skills.some(
          (s) => s.revision && row.skills.some((t) => t.id === s.id && t.revision === s.revision),
        ),
    );
    if (!other) continue;
    items.push(
      hint(
        "Related work",
        row.project,
        { kind: "task", id: other.task },
        "A verified approach from another project",
        "A recent failure and this earlier verified result used the same agent, task category and skill revision. Compare the source before reusing its approach.",
        64,
        row.task,
      ),
    );
  }
  return items;
}
export function routineHints(
  rows: LearningReview["rows"],
  completed: Array<Pick<Board, "id" | "title" | "labels"> & { parent?: string | null }>,
  now: number,
  workflows: readonly { project: string; name: string }[] = [],
) {
  const byId = new Map(completed.map((t) => [t.id, t]));
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const task = byId.get(row.task);
    if (
      !task ||
      task.parent ||
      !row.approved ||
      row.intervention ||
      row.failed ||
      row.issue ||
      !row.first ||
      /(?:wf:|review-slot:|automation:|routine:|scheduled:|step:)/i.test(task.labels)
    )
      continue;
    const title = clean(task.title)
      .toLowerCase()
      .replace(/\b\d{4}-\d{2}-\d{2}\b/g, "")
      .trim();
    if (title.length < 10) continue;
    if (
      workflows.some((w) => w.project === row.project && workflowKey(w.name) === workflowKey(title))
    )
      continue;
    const key = JSON.stringify([row.project, row.agent, workflowKey(title)]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const result: PersonalHint[] = [];
  for (const [key, group] of groups) {
    group.sort((a, b) => b.ended - a.ended);
    const last = group[0]!;
    const count = new Set(
      group.map((r) => DateTime.toDateUtc(DateTime.makeUnsafe(r.ended)).toDateString()),
    ).size;
    if (
      count < 3 ||
      new Set(group.map((r) => r.root || r.task)).size < 3 ||
      last.ended < now - 7 * day
    )
      continue;
    const title = clean(byId.get(last.task)!.title)
      .replace(/\b\d{4}-\d{2}-\d{2}\b/g, "")
      .trim();
    const chains = group.map((root) =>
      rows
        .filter(
          (child) =>
            child.project === root.project &&
            byId.get(child.task)?.parent === root.task &&
            child.first &&
            child.approved &&
            !child.failed &&
            !child.issue &&
            !child.intervention,
        )
        .sort((a, b) => a.started - b.started)
        .map((r) => ({
          task: r.task,
          title: clean(byId.get(r.task)!.title)
            .replace(/\b\d{4}-\d\d-\d\d\b/g, "")
            .trim(),
        })),
    );
    const chain = chains[0] ?? [];
    const signature = (items: typeof chain) =>
      JSON.stringify(items.map((c) => workflowKey(c.title)));
    const useChain =
      chain.length >= 2 &&
      chain.length <= 8 &&
      chain.every((c) => c.title.length >= 5) &&
      chains.filter((c) => signature(c) === signature(chain)).length >= 3;
    const steps = useChain ? chain.map((c) => c.title) : planText(title).parts;
    result.push({
      ...hint(
        "Routine",
        last.project,
        { kind: "task", id: last.task },
        "Repeat work · " + title,
        "Similar tasks succeeded on " +
          count +
          " separate days in the past month. Review an editable workflow draft before scheduling.",
        52,
        key,
      ),
      steps,
      tasks: [...group.map((r) => r.task), ...(useChain ? chain.map((r) => r.task) : [])],
    });
  }
  return result;
}
