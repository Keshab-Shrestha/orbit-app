import {
  AuthOrchestrationOperateScope,
  type PersonalHint,
  type PersonalWatch,
  type WatchReport,
} from "@orbit/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { authenticateRawRouteWithScope } from "../http.ts";
import { macResources } from "../background/MacResources.ts";
import { calendarDays, day, digest } from "./Signals.ts";
import { correlate, signals, type DB, type Incident } from "./WatchSignals.ts";
import {
  command,
  init,
  change,
  invalidate,
  policies,
  projects,
  audit,
  reconcile,
  type Policy,
  type RecordRow,
  type Command,
  type Project,
} from "./WatchLedger.ts";

function objective(p: Policy, now: number, others: Policy[], open: number) {
  if (!p.title || !p.total) return;
  const remaining = p.total - p.done;
  const days = calendarDays(p.due, now) ?? 0;
  const elapsed = Math.max(0, (now - p.started) / day);
  const expected = p.done >= 2 && elapsed >= 1 ? Math.ceil((remaining * elapsed) / p.done) : null;
  const conflict = others.filter(
    (o) => o.project !== p.project && o.total > o.done && o.due === p.due,
  ).length;
  const next = !remaining
    ? "All milestones completed."
    : p.mode === "observe"
      ? "Tracking milestones."
      : [
          days < 0
            ? "Overdue by " + -days + " days. Review the target date."
            : days === 0
              ? "Due today. Choose the smallest remaining milestone."
              : expected !== null && expected > days
                ? "At your recorded pace, about " +
                  expected +
                  " days of work remain with " +
                  days +
                  " days available. Prioritize the next milestone today."
                : now - p.changed > 3 * day
                  ? "No milestone recorded in three days. Check whether work is blocked."
                  : "Aim for " +
                    Math.ceil(remaining / days) +
                    " milestone" +
                    (Math.ceil(remaining / days) === 1 ? "" : "s") +
                    " today to stay on track.",
          open ? "Check the open issues before starting more work." : "",
          conflict
            ? "Another monitored project has the same deadline. Check the order of work."
            : "",
        ]
          .filter(Boolean)
          .join(" ");
  return { title: p.title, total: p.total, done: p.done, due: p.due, next };
}
type History = { project: string; at: number; event: string; incident: string };
type Saved = RecordRow & { count: number };
function summarize(
  all: Project[],
  policies: Policy[],
  rows: readonly Saved[],
  history: readonly History[],
  groups: Map<string, Incident>,
  input: Command,
  now: number,
  quiet: boolean,
): WatchReport {
  const hints: PersonalHint[] = [];
  const replaced = new Set<string>();
  const enrolled = policies.filter(
    (p) =>
      p.mode !== "off" &&
      all.some((a) => a.project === p.project && a.available && a.identity === p.identity),
  );
  const visible = enrolled.filter((p) => p.mode !== "observe");
  const relatedProjects = new Set(
    all.filter((a) => input.related && a.related).map((a) => a.project),
  );
  const open = rows.filter(
    (r) =>
      r.state === "open" &&
      r.expires > now &&
      groups.get(r.id)?.status === "failed" &&
      visible.some((p) => p.project === r.project),
  );
  const scopes: PersonalWatch[] = all.map((project) => {
    const p = policies.find((r) => r.project === project.project);
    const active = enrolled.find((s) => s.project === project.project);
    const own = active ? rows.filter((row) => row.project === project.project) : [];
    const resolved = own.filter((row) => row.state === "resolved" && row.ended >= row.opened);
    const count = own.filter((r) => r.state === "open" && r.expires > now).length;
    const goal = active
      ? objective(
          active,
          now,
          relatedProjects.has(active.project)
            ? visible.filter((s) => relatedProjects.has(s.project))
            : [],
          count,
        )
      : undefined;
    return {
      project: project.project,
      available: project.available,
      revision: p?.revision ?? 0,
      mode: active?.mode ?? "off",
      approved: active?.approved ?? 0,
      expires: active?.expires ?? 0,
      open: count,
      queued: own.filter((r) => r.queued > 0).length,
      ...(goal ? { goal } : {}),
      resolved: resolved.length,
      useful: own.filter((r) => r.useful).length,
      dismissed: own.filter((r) => r.dismissed).length,
      resolutionMinutes: resolved.length
        ? Math.round(
            resolved.reduce((n, row) => n + row.ended - row.opened, 0) / (60000 * resolved.length),
          )
        : null,
      suppressed: own.reduce((n, r) => n + Math.max(0, r.count - 1), 0),
      history: history
        .filter((row) => row.project === project.project && p?.identity === project.identity)
        .slice(0, 12)
        .map((r) => ({ at: r.at, event: r.event, key: r.incident.slice(0, 8) })),
    };
  });
  if (quiet) return { scopes, hints, replaced: [], summary: "" };
  const linked = new Set<string>();
  for (const row of open) {
    const event = groups.get(row.id)!;
    const scope = scopes.find((s) => s.project === row.project)!;
    for (const source of event.signals)
      if (source.task && source.runAt && source.origin === "schedule")
        replaced.add(
          digest(["Automation", { kind: "schedules" }, source.task + "|" + source.runAt]),
        );
    if (!row.ready || row.until_at > now) continue;
    const related = relatedProjects.has(row.project)
      ? open.filter(
          (r) =>
            relatedProjects.has(r.project) &&
            r.match === row.match &&
            r.project !== row.project &&
            r.ready &&
            r.until_at <= now,
        )
      : [];
    if (related.length && linked.has(row.match)) continue;
    if (related.length) linked.add(row.match);
    const pr = event.signals.find((s) => s.origin === "watch" && s.status === "failed");
    const schedule = event.signals.find((s) => s.origin === "schedule");
    const build = event.signals.find((s) => s.revision);
    const source = pr?.thread
      ? { kind: "thread" as const, id: pr.thread }
      : { kind: "schedules" as const };
    const origins = Array.from(
      new Set(
        event.signals.map((s) =>
          s.origin === "watch"
            ? "PR watch"
            : s.origin === "webhook"
              ? "signed webhook"
              : "schedule",
        ),
      ),
    );
    const historyBoost = Math.min(4, Math.max(-4, scope.useful - scope.dismissed));
    const due =
      scope.goal &&
      scope.goal.done < scope.goal.total &&
      (calendarDays(scope.goal.due, now) ?? 99) <= 2;
    const age = Math.max(0, now - row.opened);
    const delay =
      scope.resolutionMinutes != null &&
      scope.resolved >= 3 &&
      age > Math.max(60, scope.resolutionMinutes) * 60000;
    const why = [
      origins.join(" + ") + ".",
      row.draft
        ? "A local diagnosis is ready for review."
        : row.queued
          ? "A local diagnosis is queued."
          : "Check the source before retrying.",
      due ? "Your project objective is due soon." : "",
      delay ? "This has been open longer than the usual resolution time for this project." : "",
      related.length
        ? "The same revision is failing in " +
          related.length +
          " other monitored project" +
          (related.length === 1 ? "" : "s") +
          ". Check shared causes once."
        : "",
    ]
      .filter(Boolean)
      .join(" ");
    hints.push({
      id: row.id,
      planKey: row.id,
      project: row.project,
      source,
      topic: "Automation",
      stage: "Next",
      updated: event.at,
      title: build
        ? "Check failure · " + (pr ? "PR #" + pr.pr + " · " : "") + build.revision
        : (schedule?.label || "Schedule") + " · last run failed",
      why,
      weight: Math.min(89, (build ? 80 : 74) + (due ? 5 : 0) + (delay ? 3 : 0) + historyBoost),
      relatedThreads: event.signals.flatMap((s) => (s.thread ? [s.thread] : [])),
      watch: {
        revision: scope.revision,
        draft: !!row.draft,
        useful: !!row.useful,
        queued: !!row.queued,
      },
      steps: row.draft
        ? row.draft.split("\n")
        : build
          ? [
              "Review the failing check on the recorded revision.",
              "Look for a newer successful run before retrying.",
            ]
          : [
              "Open schedule history and inspect the most recent attempt.",
              "Check for partial results before running it again.",
            ],
    });
  }
  const goals = scopes.filter((s) => s.mode !== "observe" && s.goal && s.goal.done < s.goal.total);
  const priority = goals.sort((a, b) => {
    const left = calendarDays(a.goal!.due, now) ?? 100;
    const right = calendarDays(b.goal!.due, now) ?? 100;
    return (
      Number(right <= 1) - Number(left <= 1) ||
      Number(b.project === input.focus) - Number(a.project === input.focus) ||
      left - right
    );
  })[0]?.goal;
  const urgent = goals.filter((s) => (calendarDays(s.goal!.due, now) ?? 100) <= 2);
  const resolved = rows.filter(
    (r) =>
      r.state === "resolved" &&
      now - r.ended <= day &&
      visible.some((p) => p.project === r.project),
  );
  const summary = [
    goals.length
      ? goals.length +
        " active objective" +
        (goals.length === 1 ? "" : "s") +
        (urgent.length ? " · " + urgent.length + " due soon or overdue" : "")
      : "",
    hints.length ? hints.length + " open issue" + (hints.length === 1 ? "" : "s") : "",
    resolved.length ? resolved.length + " resolved in the last day" : "",
    priority
      ? priority.title + " (" + priority.done + "/" + priority.total + "). " + priority.next
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return { scopes, hints, summary, replaced: [...replaced] };
}

export const watchReport = Effect.fn("personal.watch")(function* (db: DB, input: Command) {
  yield* init(db);
  return yield* db.withTransaction(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const hour = DateTime.toDateUtc(DateTime.makeUnsafe(now)).getHours();
      const quiet = input.paused || input.muted || (input.quiet && (hour >= 22 || hour < 8));
      const all = yield* projects(db);
      const stored = yield* policies(db);
      for (const p of stored) {
        if (p.mode === "off") continue;
        const current = all.find((a) => a.project === p.project);
        if (!current?.available || current.identity !== p.identity) {
          yield* invalidate(db, p, now, "Project access changed");
        } else if (p.mode === "draft" && p.expires <= now) {
          yield* db`UPDATE mac_watch_policy SET mode='suggest',revision=revision+1,expires=0,approved=0 WHERE project=${p.project}`;
          yield* db`UPDATE mac_watch_incidents SET queued=0 WHERE project=${p.project}`;
          yield* audit(db, p, now, "Draft permission expired");
        }
      }
      const before = yield* policies(db);
      if (input.action !== "read" && input.action !== "scan") {
        const project = all.find((a) => a.project === input.project);
        const p = before.find((r) => r.project === input.project);
        if (!(yield* change(db, input, project, p, now))) return null;
      }
      const current = Array.from(yield* policies(db));
      const active = current.filter((s) => s.mode !== "off");
      const events =
        active.length && !input.paused ? yield* signals(db, active, [...input.hidden], now) : [];
      const groups = correlate(events);
      if (!input.paused && active.length)
        yield* reconcile(db, active, groups, now, quiet, input.action === "scan");
      if (input.action === "scan") {
        yield* db`DELETE FROM mac_watch_sources WHERE incident IN (SELECT id FROM mac_watch_incidents WHERE expires<${now - 30 * day})`;
        yield* db`DELETE FROM mac_watch_incidents WHERE expires<${now - 30 * day}`;
        yield* db`DELETE FROM mac_watch_history WHERE at<${now - 30 * day}`;
      }
      const rows =
        yield* db<Saved>`SELECT i.*,(SELECT count(*) FROM mac_watch_sources s WHERE s.incident=i.id) count
      FROM mac_watch_incidents i WHERE i.observed>=${now - 30 * day} ORDER BY i.drafted DESC,i.opened DESC,i.id`;
      const history =
        yield* db<History>`SELECT project,at,event,incident FROM mac_watch_history WHERE at>=${now - 30 * day} ORDER BY at DESC,rowid DESC LIMIT 500`;
      return summarize(all, current, rows, history, groups, input, now, quiet);
    }),
  );
});

export const watchRoute = HttpRouter.add(
  "POST",
  "/api/rag/personal-watch",
  Effect.andThen(
    authenticateRawRouteWithScope(AuthOrchestrationOperateScope, true),
    Effect.gen(function* () {
      if (!macResources) return HttpServerResponse.empty({ status: 404 });
      const input = yield* HttpServerRequest.schemaBodyJson(command);
      const result = yield* watchReport(yield* SqlClient.SqlClient, input);
      if (!result) return HttpServerResponse.empty({ status: 409 });
      return HttpServerResponse.jsonUnsafe(result, { headers: { "cache-control": "no-store" } });
    }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 }))),
  ),
);
