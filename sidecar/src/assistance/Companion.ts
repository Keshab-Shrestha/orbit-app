import { experiences } from "../workflows/Experience.ts";
// @effect-diagnostics nodeBuiltinImport:off -- read the native workflow receipt summary.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { AuthOrchestrationOperateScope } from "@orbit/contracts";
import { operationSummary, running } from "@orbit/shared/operation";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { authenticateRawRouteWithScope } from "../http.ts";
import { home, macSnapshot, workspaceHold } from "../background/MacResources.ts";
import { desktopHost } from "../desktopHost.ts";
import { workspaceStamp } from "../goals/WorkspaceContinuity.ts";
import { controlOperation } from "../workflows/OperationRoute.ts";
import {
  initOperations,
  listOperations,
  readOperation,
  saveOperation,
} from "../workflows/OperationStore.ts";
import { initialize, sensitive, visible, owner, projectWork } from "../rag/continuity.ts";
import { clean, day } from "./Signals.ts";
import { build as briefing } from "./PersonalBriefing.ts";

const text = (n: number) => Schema.String.check(Schema.isMaxLength(n));
const input = Schema.Struct({
  action: Schema.Literals([
    "snapshot",
    "detail",
    "pause",
    "resume",
    "stop",
    "expand",
    "draft",
    "inbox",
    "dismiss",
    "briefing",
  ]),
  role: Schema.optionalKey(Schema.Literals(["view", "supervise", "execute"])),
  pairing: Schema.optionalKey(text(64)),
  client: Schema.optionalKey(text(20)),
  machine: Schema.optionalKey(text(100)),
  id: Schema.optionalKey(text(160)),
  revision: Schema.optionalKey(Schema.Number),
  project: Schema.optionalKey(text(160)),
  message: Schema.optionalKey(text(3000)),
});
const reply = (data: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(data, { status, headers: { "cache-control": "no-store" } });
const fail = (error: string) => reply({ error }, 409);
async function lastMacSteps() {
  try {
    const rows: unknown = JSON.parse(await readFile(join(home, "mac-workflows.json"), "utf8"));
    if (!Array.isArray(rows)) return [];
    return rows.slice(0, 3).map((r) => ({
      mode: clean(String(r.mode)),
      at: Number(r.at),
      state: clean(String(r.state)),
      total: Number(r.total),
      steps: Array.isArray(r.results) ? r.results.length : 0,
    }));
  } catch {
    return [];
  }
}
export const companionRoute = HttpRouter.add(
  "POST",
  "/api/rag/companion",
  Effect.andThen(
    authenticateRawRouteWithScope(AuthOrchestrationOperateScope, true),
    Effect.gen(function* () {
      if (!desktopHost) return HttpServerResponse.empty({ status: 404 });
      const q = yield* HttpServerRequest.schemaBodyJson(input);
      const db = yield* SqlClient.SqlClient;
      const now = yield* Clock.currentTimeMillis;
      const full = q.role === "execute";
      const control = full || q.role === "supervise";
      const action = q.action;
      if (action === "inbox" || action === "dismiss" || action === "draft") {
        yield* db`CREATE TABLE IF NOT EXISTS mac_device_drafts(
       id TEXT PRIMARY KEY, project TEXT NOT NULL, message TEXT NOT NULL, client TEXT NOT NULL, created INTEGER NOT NULL, closed INTEGER NOT NULL DEFAULT 0)`;
        yield* db`DELETE FROM mac_device_drafts WHERE created<${now - 7 * day}`;
        if (action === "inbox") {
          const rows = yield* db<{
            id: string;
            project: string;
            client: string;
            message: string;
            created: number;
          }>`SELECT d.id,d.project,d.client,d.message,d.created FROM mac_device_drafts d
       JOIN projection_projects p ON p.project_id=d.project WHERE p.deleted_at IS NULL AND p.archived_at IS NULL AND d.closed=0 ORDER BY d.created DESC LIMIT 15`;
          return reply({ rows });
        }
        if (!q.id || !/^[a-f0-9-]{36}$/.test(q.id)) return fail("Draft identity unavailable.");
        if (action === "dismiss") {
          yield* db`UPDATE mac_device_drafts SET closed=1,message='' WHERE id=${q.id}`;
          return reply({ ok: true });
        }
        const message = q.message?.trim();
        if (!full || !q.project || !message || sensitive(message))
          return fail("Check the project and remove sensitive information.");
        const client = q.client === "Safari" ? "Safari" : "Companion";
        const accepted =
          yield* db`INSERT OR IGNORE INTO mac_device_drafts (id,project,message,client,created)
       SELECT ${q.id},project_id,${message},${client},${now} FROM projection_projects
       WHERE project_id=${q.project} AND archived_at IS NULL AND deleted_at IS NULL
       AND (SELECT count(*) FROM mac_device_drafts WHERE closed=0)<50 RETURNING id`;
        if (
          !accepted.length &&
          !(yield* db`SELECT id FROM mac_device_drafts WHERE id=${q.id} AND project=${q.project} AND message=${message}`)
            .length
        )
          return fail("Draft unavailable or already reviewed. Refresh before continuing.");
        return reply({ ok: true });
      }
      if (!q.role || !q.pairing) return fail("Use the paired phone link.");
      if (action === "briefing" && full) {
        const result = yield* briefing({ related: false });
        return reply({
          items: result.items
            .slice(0, 6)
            .map((h) => ({ title: clean(h.title), why: clean(h.why) })),
          verified: result.verified,
          completed: result.completed,
        });
      }
      yield* initOperations(db);
      if (action === "snapshot") {
        const mac = macSnapshot();
        const rows = (yield* listOperations(db)).slice(0, 35).map((r) => ({
          id: r.id,
          revision: r.revision,
          name: clean(r.name) || "Project operation",
          state: r.state,
          total: r.total,
          done: r.done,
          verified: r.verified,
          active: r.active,
          blocked: r.blocked,
          queued: r.queued,
          attention: r.attention,
          end: r.end,
          paused: r.paused,
          sample: !!r.sampleReady,
          eta: r.eta,
          working: (r.working ?? []).map((name) => clean(name ?? "")).filter(Boolean),
          tokens: r.tokens,
          unknown: r.unknown,
          cost: r.cost,
          reason: full
            ? clean(r.recommendation)
            : /drive|disk|storage|volume|workspace/i.test(r.hold || "")
              ? "Check the original project drive on the Mac."
              : /provider|quota|rate limit/i.test(r.hold || "")
                ? "Check provider availability or usage limits."
                : r.attention
                  ? "Review the blocked items on the Mac."
                  : "",
          started: r.started,
        }));
        const projects = full
          ? yield* db<{
              id: string;
              title: string;
            }>`SELECT project_id id,title FROM projection_projects WHERE deleted_at IS NULL AND archived_at IS NULL ORDER BY updated_at DESC LIMIT 100`
          : [];
        yield* initialize(db);
        const recent = yield* db<{
          id: string;
        }>`SELECT t.project_id id FROM goals g JOIN orchestration_v2_projection_threads t ON g.starter_thread_id=t.thread_id
          JOIN projection_projects p ON p.project_id=t.project_id WHERE p.deleted_at IS NULL AND p.archived_at IS NULL
          AND g.status='approved' AND ${visible(db)} AND ${owner(db)} GROUP BY t.project_id ORDER BY max(g.updated_at) DESC LIMIT 6`;
        const teams = (yield* Effect.forEach(recent, (r) => projectWork(db, r.id)))
          .flat()
          .filter((g) => g.total > 0)
          .sort(
            (a, b) =>
              Number(b.review > 0) - Number(a.review > 0) ||
              Number(a.total === a.returned) - Number(b.total === b.returned) ||
              b.updated.localeCompare(a.updated),
          )
          .slice(0, 10)
          .map((g) => ({
            id: g.id,
            title: g.title,
            updated: g.updated,
            total: g.total,
            returned: g.returned,
            checked: g.checked,
            review: g.review,
            ...(full ? { thread: g.thread } : {}),
            agents: g.agents.map((a) => ({
              name: clean(a.name) || "Agent",
              returned: a.returned,
              total: a.total,
              checked: a.checked,
            })),
          }));
        const threads = full
          ? yield* db<{ id: string; project: string; title: string; updated: string }>`
       SELECT t.thread_id id,t.project_id project,t.title,t.updated_at updated FROM orchestration_v2_projection_threads t JOIN projection_projects p ON p.project_id=t.project_id
       WHERE p.archived_at IS NULL AND p.deleted_at IS NULL AND ${visible(db)} AND ${owner(db)} ORDER BY t.updated_at DESC LIMIT 6`
          : [];
        const jobs = yield* db<{
          status: string;
          count: number;
        }>`SELECT status,count(*) count FROM orchestration_v2_projection_runs WHERE completed_at IS NULL AND status IN ('running','starting','preparing','queued') GROUP BY status`;
        return reply({
          now,
          role: q.role,
          pairing: q.pairing,
          machine: q.machine,
          rows,
          teams,
          jobs,
          projects: projects.filter((p) => clean(p.title)),
          threads: threads.filter((t) => clean(t.title)),
          mac: {
            stale: mac.stale,
            level: mac.level,
            limit: mac.limit,
            thermal: mac.thermal,
            sampled: mac.sampled,
            diskHolds: mac.diskHolds,
            waiting: mac.waiting,
          },
          receipts: yield* Effect.promise(lastMacSteps),
        });
      }
      if (!q.id || !control) return fail("This device cannot change work.");
      const op = yield* readOperation(db, q.id);
      if (!op || op.revision !== q.revision)
        return fail("The operation changed. Refresh before deciding.");
      const [project] = yield* db<{
        workspace_root: string;
      }>`SELECT workspace_root FROM projection_projects WHERE project_id=${op.spec.project} AND archived_at IS NULL AND deleted_at IS NULL`;
      if (!project || op.root !== project.workspace_root)
        return fail("Project changed. Review on the Mac.");
      if (action === "detail") {
        const summary = operationSummary(op, now);
        return reply({
          sample: summary.sampleReady,
          items: op.items
            .filter((i) => i.proof || running(i) || i.phase === "blocked")
            .sort(
              (a, b) =>
                Number(b.phase === "blocked") - Number(a.phase === "blocked") ||
                Number(running(b)) - Number(running(a)) ||
                a.index - b.index,
            )
            .slice(0, 50)
            .map((i) => ({
              index: i.index + 1,
              phase: i.phase,
              verified: !!i.proof,
              model: clean(i.attempts.at(-1)?.model ?? ""),
              agent: clean(i.attempts.at(-1)?.name ?? ""),
              evidence: full ? clean(i.proof || i.note) : "",
            })),
        });
      }
      if (!["pause", "resume", "stop", "expand"].includes(action) || (action === "expand" && !full))
        return fail("Review this action on the Mac.");
      if (action === "resume" || action === "expand") {
        if (
          op.stamp !== (yield* Effect.promise(() => workspaceStamp(op.root))) ||
          (yield* Effect.promise(() => workspaceHold(op.root, !!op.spec.output)))
        )
          return fail("Restore the original project drive on the Mac.");
        if (action === "expand" && op.spec.experience) {
          if (!(yield* experiences(db, op.spec.project, now, op.spec.experience)).length)
            return fail("Method changed. Review on the Mac.");
        }
      }
      if ((action === "pause" && op.paused) || (action === "resume" && !op.paused))
        return fail("Already updated.");
      if (action !== "pause" && action !== "resume" && action !== "stop" && action !== "expand")
        return fail("Unknown action.");
      const issue = yield* Effect.promise(() =>
        controlOperation(op, { action, revision: op.revision }, now),
      );
      if (issue) return fail(issue);
      if (!(yield* saveOperation(db, op, now)))
        return fail("Another device updated this run. Refresh.");
      return reply({ ok: true, revision: op.revision });
    }).pipe(
      Effect.orElseSucceed(() => fail("Unable to confirm the result. Refresh before retrying.")),
    ),
  ),
);
