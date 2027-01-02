import {
  AuthOrchestrationOperateScope,
  ThreadId,
  type PersonalBriefing,
  type PersonalHint,
} from "@orbit/contracts";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { authenticateRawRouteWithScope } from "../http.ts";
import { watchReport } from "./PersonalWatch.ts";
import { watchPreferences } from "./WatchLedger.ts";
import { listOperations } from "../workflows/OperationStore.ts";
import { batchHints, estimatePlans, organize } from "./AdaptiveDay.ts";
import { readPlans, planHints, anticipate, type Plan } from "./DailyPlan.ts";
import { briefingDecisions } from "../rag/continuity.ts";
import { currentLearning } from "../improve/ContinuousLearning.ts";
import { macSnapshot, home } from "../background/MacResources.ts";
import { desktopHost } from "../desktopHost.ts";
import {
  digest,
  localSources,
  boardHints,
  automationHints,
  day,
  clean,
  dated,
  hint,
  learningHints,
  routineHints,
} from "./Signals.ts";

const request = Schema.Struct({
  thread: Schema.optionalKey(ThreadId),
  related: Schema.Boolean,
  watch: Schema.optionalKey(watchPreferences),
});
type Project = { id: string; root: string; enabled: number; team: number };
export const build = Effect.fn("personal.briefing")(function* (input: typeof request.Type) {
  const db = yield* SqlClient.SqlClient;
  const now = yield* Clock.currentTimeMillis;
  const [exists] = yield* db`SELECT 1 FROM sqlite_master WHERE name='mac_continuity'`;
  const join = exists
    ? db.literal("LEFT JOIN mac_continuity c ON c.project=p.project_id")
    : db.literal("LEFT JOIN (SELECT NULL AS project,0 AS enabled,0 AS team) c ON 0");
  const notExcluded = exists
    ? db.literal(
        "AND NOT EXISTS (SELECT 1 FROM mac_continuity_exclusions x WHERE x.thread=t.thread_id AND x.project=t.project_id)",
      )
    : db.literal("");
  const projects = yield* db<Project>`
    SELECT p.project_id AS id,p.workspace_root AS root,c.enabled,c.team FROM projection_projects p ${join}
    WHERE p.archived_at IS NULL AND p.deleted_at IS NULL
    ORDER BY p.pinned_at DESC,p.updated_at DESC`;
  const known = new Map(projects.map((p) => [p.id, p]));
  let room: string | null = null;
  if (input.thread) {
    const [row] = yield* db<{
      project: string;
    }>`SELECT t.project_id AS project FROM orchestration_v2_projection_threads t
    WHERE t.thread_id=${input.thread} AND t.archived_at IS NULL AND t.deleted_at IS NULL
    AND json_extract(t.payload_json,'$.guestShare') IS NULL
    AND json_extract(t.payload_json,'$.lineage.relationshipToParent') IS NULL
    AND json_extract(t.payload_json,'$.historyOrigin') IS NULL
    AND json_extract(t.payload_json,'$.delegatedFrom') IS NULL
    AND json_extract(t.payload_json,'$.lineage.sideChat') IS NOT 1 ${notExcluded}`;
    if (!row || !known.has(row.project)) return { items: [] as PersonalHint[] };
    room = row.project;
  }
  const items: PersonalHint[] = [];
  const local = yield* Effect.try({
    try: () => localSources(home, now),
    catch: () => "Local store unavailable" as const,
  }).pipe(Effect.orElseSucceed(() => null));
  const scoped = projects.filter((p) => !room || p.id === room);
  if (local) {
    const tasks = local.tasks.map((t) => t.id);
    const taskIds = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)))(
      tasks,
    );
    const linked = tasks.length
      ? yield* db<{
          id: string;
          project: string | null;
        }>`SELECT b.task_id AS id, t.project_id AS project
   FROM task_runs b LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id=b.thread_id AND t.project_id=b.project_id
    AND t.archived_at IS NULL AND t.deleted_at IS NULL AND json_extract(t.payload_json,'$.guestShare') IS NULL ${notExcluded}
   WHERE b.task_id IN (SELECT value FROM json_each(${taskIds})) AND NOT EXISTS(SELECT 1 FROM task_runs n WHERE n.task_id=b.task_id AND (n.started_at,n.rowid)>(b.started_at,b.rowid))`
      : [];
    const links = new Map(linked.map((row) => [row.id, row.project]));
    items.push(...boardHints(local.tasks, links, now), ...automationHints(local.runs, now));
  }
  const scheduled = yield* db<{
    project: string;
    id: string;
    title: string;
    next: string | null;
    last: string | null;
    status: string;
  }>`
  SELECT project_id AS project,task_id AS id,title,next_run_at AS next,last_run_at AS last,last_run_status AS status
  FROM scheduled_tasks WHERE enabled=1 AND (${room} IS NULL OR project_id=${room}) ORDER BY next_run_at LIMIT 500`;
  const mac = macSnapshot();
  const byDisk = new Map<string, Array<(typeof scheduled)[number]>>();
  for (const job of scheduled) {
    const project = known.get(job.project);
    if (!project) continue;
    const mount = project.root?.match(/^\/Volumes\/[^/]+/)?.[0];
    const soon = job.next && Date.parse(job.next) <= now + day && Date.parse(job.next) > now;
    if (soon && mount && !mac.stale && mac.volumes.length) {
      const disk = mac.volumes.find((d) => d.root === mount);
      if (
        !disk ||
        disk.changed ||
        disk.readOnly ||
        (disk.free != null && disk.free < 512 * 1024 * 1024)
      ) {
        const list = byDisk.get(mount) ?? [];
        list.push(job);
        byDisk.set(mount, list);
        continue;
      }
    }
    if (
      job.status === "failed" &&
      job.last &&
      Date.parse(job.last) > now - 3 * day &&
      clean(job.title)
    ) {
      items.push(
        hint(
          "Automation",
          job.project,
          { kind: "schedules" },
          clean(job.title) + " · last scheduled run failed",
          "The most recent scheduled attempt failed within three days. Check the schedule and its history.",
          78,
          job.id + "|" + job.last,
        ),
      );
    }
  }
  for (const [root, jobs] of byDisk) {
    const disk = mac.volumes.find((d) => d.root === root);
    const reason = !disk
      ? "unavailable"
      : disk.changed
        ? "different volume"
        : disk.readOnly
          ? "read-only"
          : "low space";
    items.push(
      hint(
        "Storage",
        jobs[0]!.project,
        { kind: "schedules" },
        (clean(root.slice(9)) || "External drive") + " · " + reason,
        jobs.length +
          " enabled " +
          (jobs.length === 1 ? "schedule depends" : "schedules depend") +
          " on this drive in the next 24 hours. Check the original volume before the next run.",
        97,
        root +
          "|" +
          reason +
          "|" +
          jobs
            .map((j) => j.id)
            .sort()
            .join("|"),
      ),
    );
  }
  if (!room && !mac.stale && mac.limit <= 2) {
    items.push(
      hint(
        "Resources",
        null,
        { kind: "resources" },
        "Reduced agent capacity",
        "Orbit has temporarily limited new agent starts to " +
          mac.limit +
          ". Check Mac resources before starting a large batch.",
        70,
        "pressure",
      ),
    );
  }
  const enabled = new Set(scoped.filter((p) => p.enabled && (!room || p.team)).map((p) => p.id));
  const capacity = mac.stale ? -1 : mac.limit;
  const [available] = yield* db`SELECT 1 FROM sqlite_master WHERE name='mac_operations'`;
  const batches = available
    ? (yield* listOperations(db)).filter((r) => enabled.has(r.project))
    : [];
  items.push(...batchHints(batches, now, capacity));
  const plans: Plan[] = [];
  for (const project of scoped.filter((p) => p.enabled && (!room || p.team)).slice(0, 12)) {
    plans.push(
      ...(yield* readPlans(db, project.id, input.thread ?? "").pipe(
        Effect.orElseSucceed(() => []),
      )),
    );
    const decisions = yield* briefingDecisions(db, project.id, !!room).pipe(
      Effect.orElseSucceed(() => []),
    );
    const seen = new Set<string>();
    for (const entry of decisions) {
      const age = Math.floor((now - Date.parse(entry.date)) / day);
      if (!(age >= 0 && age <= 30) || !clean(entry.title) || seen.has(entry.thread)) continue;
      const source = { kind: "thread" as const, id: entry.thread };
      const dates = [
        ...entry.text.matchAll(
          /\b(?:due(?: by| on)?|deadline(?: is| on)?)\s*[:=]?\s*(\d{4}-\d{2}-\d{2})\b/gi,
        ),
      ].map((m) => m[1]!);
      if (/^(deadline|due)$/i.test(entry.field) && /^\d{4}-\d{2}-\d{2}$/.test(entry.text.trim()))
        dates.push(entry.text.trim());
      if (
        dates.length &&
        /\b(?:not|no|ignore|cancelled|canceled|previous|old|removed|was|completed|done)\b/i.test(
          entry.text,
        )
      )
        continue;
      if (dates.length === 1) {
        items.push(
          ...dated(
            dates[0]!,
            now,
            project.id,
            source,
            clean(entry.title),
            entry.id + "|" + entry.version,
          ),
        );
      } else if (
        !dates.length &&
        entry.kind === "next step" &&
        age >= 2 &&
        age <= 14 &&
        !/^(?:done|complete[d]?|cancelled|canceled|none|closed)\b/i.test(entry.text.trim())
      ) {
        const [quiet] =
          yield* db`SELECT 1 FROM orchestration_v2_projection_threads t WHERE t.thread_id=${entry.thread}
       AND NOT EXISTS(SELECT 1 FROM orchestration_v2_projection_messages m WHERE m.thread_id=t.thread_id
        AND m.role='user' AND m.created_at>${entry.date}) AND NOT EXISTS(SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id AND r.completed_at IS NULL)`;
        if (quiet)
          items.push(
            hint(
              "Follow-up",
              project.id,
              source,
              "Revisit " + clean(entry.title),
              "Your last recorded next step was " +
                age +
                " days ago. Check whether it is still needed.",
              63,
              entry.id + "|" + entry.version,
            ),
          );
      }
      seen.add(entry.thread);
    }
  }
  items.push(...planHints(plans, now, !room && input.related, capacity));
  if (!room) {
    const learning = yield* currentLearning(db).pipe(Effect.catchCause(() => Effect.succeed(null)));
    if (learning && local) {
      const excluded = exists
        ? yield* db<{
            id: string;
          }>`SELECT DISTINCT tr.task_id AS id FROM task_runs tr JOIN mac_continuity_exclusions x ON x.project=tr.project_id AND x.thread=tr.thread_id`
        : [];
      const hidden = new Set(excluded.map((r) => r.id));
      const rows = learning.rows.filter((row) => !hidden.has(row.task) && known.has(row.project));
      estimatePlans(items, plans, rows, now);
      const visibleTasks = new Set(rows.map((row) => row.task));
      const patterns = learning.patterns.filter((p) =>
        p.evidence.every((id) => visibleTasks.has(id) && !local.decided.has(id)),
      );
      items.push(
        ...learningHints(
          { ...learning, rows, patterns },
          now,
          new Set(scoped.filter((p) => p.enabled).map((p) => p.id)),
          input.related,
        ),
        ...anticipate(rows, now, new Set(scoped.filter((p) => p.enabled).map((p) => p.id))),
        ...routineHints(rows, local.completed, now, local.workflows),
      );
    }
  }
  const today = batches.filter(
    (r) =>
      r.end > 0 &&
      r.end <= now &&
      r.state === "Complete" &&
      DateTime.toDateUtc(DateTime.makeUnsafe(r.end)).toDateString() ===
        DateTime.toDateUtc(DateTime.makeUnsafe(now)).toDateString(),
  );
  return {
    items: organize(
      items.filter((i) => (!room || i.project === room) && (!i.project || known.has(i.project))),
    ),
    capacity,
    completed: today.length,
    settled: room
      ? {}
      : Object.fromEntries(
          batches
            .filter(
              (r) =>
                r.end > 0 &&
                r.end <= now &&
                r.end >= now - 7 * day &&
                r.state === "Complete" &&
                clean(r.name),
            )
            .slice(0, 200)
            .map((r) => [digest(["operation", r.id]), r.done]),
        ),
    verified: today.reduce((sum, r) => sum + r.verified, 0),
  };
});
export const personalBriefingRoute = HttpRouter.add(
  "POST",
  "/api/rag/personal-briefing",
  Effect.andThen(
    authenticateRawRouteWithScope(AuthOrchestrationOperateScope, true),
    Effect.gen(function* () {
      if (!desktopHost) return HttpServerResponse.empty({ status: 404 });
      const input = yield* HttpServerRequest.schemaBodyJson(request);
      const { items, ...dayInfo } = yield* build(input);
      const watch =
        input.watch && !input.thread
          ? yield* watchReport(yield* SqlClient.SqlClient, {
              ...input.watch,
              related: input.related && input.watch.related,
              action: "read",
            }).pipe(Effect.catchCause(() => Effect.succeed(null)))
          : null;
      const distinct = watch
        ? organize([...watch.hints, ...items.filter((h) => !watch.replaced.includes(h.id))])
        : items;
      const result: PersonalBriefing = {
        ...dayInfo,
        ...(watch?.summary ? { intelligence: watch.summary } : {}),
        asOf: yield* Clock.currentTimeMillis,
        items: distinct.map((item) => ({
          ...item,
          stage:
            item.stage ??
            (item.weight >= 90
              ? "Now"
              : item.topic === "Related work" ||
                  item.topic === "Learning" ||
                  item.topic === "Routine"
                ? "Opportunity"
                : item.topic === "Resources"
                  ? "Watching"
                  : "Next"),
        })),
      };
      return HttpServerResponse.jsonUnsafe(result, { headers: { "cache-control": "no-store" } });
    }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 }))),
  ),
);
