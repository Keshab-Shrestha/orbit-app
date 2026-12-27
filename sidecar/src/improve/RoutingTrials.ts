import { cheaper, forecast, wholeTasks } from "./TaskForecast.ts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { TaskRoutingPolicy, ServerProvider } from "@orbit/contracts";
import {
  cleanResult,
  grouped,
  independent,
  type Preference,
  type RoutingTrial,
  type WorkResult,
} from "@orbit/shared/agentPerformance";

import * as Schema from "effect/Schema";

const codec = Schema.fromJsonString(
  Schema.Struct({
    key: Schema.String,
    project: Schema.String,
    category: Schema.String,
    agent: Schema.String,
    instance: Schema.String,
    version: Schema.NullOr(Schema.String),
    target: Schema.String,
    previous: Schema.String,
    revision: Schema.Int,
    baseline: Schema.Int,
    baselineSize: Schema.Int,
    economyTrial: Schema.optional(Schema.Boolean),
    reference: Schema.Struct({
      cost: Schema.NullOr(Schema.Number),
      tokens: Schema.NullOr(Schema.Number),
      durationMs: Schema.NullOr(Schema.Number),
    }),
    issued: Schema.Int,
    successes: Schema.Int,
    size: Schema.Int,
    id: Schema.String,
    started: Schema.Number,
    until: Schema.Number,
    state: Schema.Literals(["observing", "restored", "retained", "stopped"]),
    count: Schema.Int,
    wins: Schema.Int,
    reason: Schema.String,
  }),
);
const encode = Schema.encodeEffect(codec);
type DB = SqlClient.SqlClient;
type Settings = { policy: TaskRoutingPolicy; revision: number };
const day = 86400000;
const wins = (rows: WorkResult[]) => rows.filter(cleanResult).length;
const active = (t: RoutingTrial) => t.state === "observing" || t.state === "retained";
const scope = (r: WorkResult) => JSON.stringify([r.project, r.agent, r.category, r.instance]);
const mean = (a: WorkResult[], key: "cost" | "tokens" | "durationMs") => {
  const values = a.flatMap((r) => (r[key] === null ? [] : [r[key]]));
  return values.length >= 3 ? values.reduce((sum, n) => sum + n, 0) / values.length : null;
};
const referenceFor = (rows: WorkResult[]) => ({
  cost: mean(rows, "cost"),
  tokens: mean(rows, "tokens"),
  durationMs: mean(rows, "durationMs"),
});
function excessive(a: WorkResult[], b: Preference["reference"]) {
  return (["cost", "tokens", "durationMs"] as const).some((key) => {
    const current = mean(a, key),
      prior = b[key];
    return (
      current !== null && prior !== null && current > prior * (key === "durationMs" ? 1.5 : 1.2)
    );
  });
}
export function propose(
  rows: WorkResult[],
  settings: Settings,
  providers: readonly ServerProvider[],
  last: RoutingTrial | null,
) {
  if (!settings.policy.automatic || (last && active(last))) return [];
  const proposals: Preference[] = [];
  for (const group of grouped(
    wholeTasks(rows).filter(
      (r) =>
        (r.eligible || r.outcome === "provider") &&
        r.automatic &&
        r.instance &&
        r.requested &&
        !r.experiment,
    ),
    scope,
  )) {
    const first = group[0]!;
    const provider = providers.find((p) => p.instanceId === first.instance);
    if (
      !provider ||
      !provider.enabled ||
      !provider.installed ||
      provider.status !== "ready" ||
      provider.auth.status === "unauthenticated"
    )
      continue;
    const approved = settings.policy.models.filter(
      (m) =>
        m.instanceId === provider.instanceId &&
        (m.kind === "all" || m.kind === first.category) &&
        provider.models.some((p) => p.slug === m.model && !p.isLegacy),
    );
    if (approved.length < 2) continue;
    const matches = group.filter(
      (r) =>
        approved.some((m) => m.model === r.requested) &&
        (!r.version || r.version === provider.version),
    );
    const models = grouped(matches, (r) => r.requested!)
      .map((g) => independent(g).slice(0, 20))
      .filter((g) => g.length >= 4);
    const sorted = models.sort(
      (a, b) =>
        wins(b) / b.length - wins(a) / a.length ||
        (forecast(a)?.perSuccess ?? Infinity) - (forecast(b)?.perSuccess ?? Infinity),
    );
    const best = sorted[0];
    if (!best || wins(best) < 3) continue;
    const target = best[0]!.requested!;
    const previousGroup = sorted
      .slice(1)
      .find(
        (g) =>
          g[0]!.requested !== target &&
          approved.find((m) => m.model === g[0]!.requested)?.economy ===
            approved.find((m) => m.model === target)?.economy,
      );
    if (!previousGroup) continue;
    const overlap = new Set(previousGroup.map((r) => r.root));
    const a = best.filter((r) => !overlap.has(r.root)),
      b = previousGroup.filter((r) => !best.some((s) => s.root === r.root));
    const economyTrial = cheaper(a, b);
    if (
      a.length < 4 ||
      b.length < 4 ||
      wins(a) < 3 ||
      (!economyTrial && wins(a) / a.length - wins(b) / b.length < 0.2) ||
      excessive(a, referenceFor(b))
    )
      continue;
    const previous = b[0]!.requested!;
    if (
      last &&
      last.project === first.project &&
      last.agent === first.agent &&
      last.category === first.category &&
      last.instance === first.instance &&
      last.target === target &&
      a.filter((r) => r.started > last.started).length < 4
    )
      continue;
    const key = JSON.stringify([
      scope(first),
      target,
      previous,
      provider.version,
      settings.revision,
      economyTrial,
      ...[...a, ...b].map((r) => [r.task, cleanResult(r), r.cost]),
    ]);
    proposals.push({
      key,
      project: first.project,
      category: first.category,
      agent: first.agent,
      instance: provider.instanceId,
      version: provider.version,
      target,
      previous,
      revision: settings.revision,
      baseline: wins(b),
      baselineSize: b.length,
      reference: referenceFor(b),
      ...(economyTrial ? { economyTrial: true } : {}),
      successes: wins(a),
      size: a.length,
    });
  }
  return proposals.slice(0, 5);
}
const init = (db: DB) =>
  db`CREATE TABLE IF NOT EXISTS mac_routing_trial (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL)`;
const load = Effect.fn("routing.trial")(function* (db: DB) {
  const [row] = yield* db<{ body: string }>`SELECT body FROM mac_routing_trial WHERE id=1`;
  return row ? yield* Schema.decodeEffect(codec)(row.body) : null;
});
const save = Effect.fn("routing.trialSave")(function* (
  db: DB,
  old: RoutingTrial | null,
  next: RoutingTrial,
) {
  const previous = old ? yield* encode(old) : null;
  const saved = yield* db`INSERT INTO mac_routing_trial (id,body) SELECT 1,${yield* encode(next)}
    WHERE ${previous} IS NULL OR EXISTS(SELECT 1 FROM mac_routing_trial WHERE id=1)
    ON CONFLICT(id) DO UPDATE SET body=excluded.body WHERE mac_routing_trial.body=${previous} RETURNING id`;
  return saved.length === 1;
});
export const updateTrial = Effect.fn("routing.updateTrial")(function* (
  db: DB,
  rows: WorkResult[],
  settings: Settings,
  now: number,
  providers?: readonly ServerProvider[],
) {
  yield* init(db);
  const old = yield* load(db);
  if (!old || !active(old)) return old;
  const provider = providers?.find((p) => p.instanceId === old.instance);
  const recent = independent(
    wholeTasks(rows).filter(
      (r) =>
        r.experiment === old.id &&
        r.project === old.project &&
        r.started >= old.started &&
        r.agent === old.agent &&
        r.category === old.category &&
        r.instance === old.instance &&
        r.requested === old.target,
    ),
  );
  const count = recent.length;
  const next = { ...old, count, wins: wins(recent) };
  const sample = recent.slice(0, 6);
  const cost = forecast(sample)?.cost;
  const savings =
    cost != null &&
    old.reference.cost !== null &&
    cost < old.reference.cost * 0.9 &&
    wins(sample) / sample.length >= old.baseline / old.baselineSize;
  const stop = (reason: string) => {
    next.state = "restored";
    next.reason = reason;
  };
  if (!settings.policy.automatic || settings.revision !== old.revision)
    stop("Routing settings changed");
  else if (provider && provider.version !== old.version) stop("Provider version changed");
  else if (
    recent
      .slice(0, 3)
      .filter(
        (r) => r.outcome !== "completed" || r.corrected || (r.rating !== null && r.rating <= 2),
      ).length >= 2
  )
    stop("Two recent failures, corrections or rejections");
  else if (old.economyTrial && count >= 3 && !savings)
    stop("Whole-task savings or verified success did not hold");
  else if (excessive(recent.slice(0, 6), old.reference)) stop("Time or usage increased");
  else if (
    count >= 3 &&
    wins(recent.slice(0, 6)) / Math.min(6, count) < old.baseline / old.baselineSize - 0.1
  )
    stop("Verified first-pass rate fell");
  else if (old.state === "observing" && (count >= 6 || now >= old.until)) {
    if (
      count >= 5 &&
      (old.economyTrial ? savings : next.wins / count >= old.baseline / old.baselineSize + 0.15) &&
      next.wins / count >= 0.75 &&
      now < old.started + 30 * day
    ) {
      next.state = "retained";
      next.reason = old.economyTrial
        ? "Lower whole-task cost with stable verified results"
        : "Verified first-pass rate improved";
      next.until = old.started + 30 * day;
    } else stop(count < 5 ? "Insufficient evidence" : "No clear improvement");
  } else if (now >= old.until) stop("Preference expired");
  if (old.state === next.state && old.count === next.count && old.wins === next.wins) return old;
  return (yield* save(db, old, next)) ? next : yield* load(db);
});
export const changeTrial = Effect.fn("routing.changeTrial")(function* (
  db: DB,
  old: RoutingTrial | null,
  proposal: Preference | undefined,
  stop: string | undefined,
  now: number,
) {
  if (stop && old && active(old) && stop === old.id)
    return yield* save(db, old, { ...old, state: "stopped", reason: "Stopped by you" });
  if (!proposal || stop || (old && active(old))) return false;
  return yield* save(db, old, {
    ...proposal,
    id: String(now),
    started: now,
    until: now + 7 * day,
    state: "observing",
    count: 0,
    issued: 0,
    wins: 0,
    reason: proposal.economyTrial
      ? "Comparing whole-task cost and verified first passes"
      : "Comparing verified first passes",
  });
});
export const hasTrial = Effect.fn("routing.hasTrial")(function* (db: DB) {
  const [table] =
    yield* db`SELECT 1 FROM sqlite_master WHERE type='table' AND name='mac_routing_trial'`;
  if (!table) return false;
  const current = yield* load(db);
  return !!current && active(current);
});
export const preference = Effect.fn("routing.preference")(function* (
  db: DB,
  project: string,
  category: string,
  agent: string,
  now: number,
) {
  const [table] =
    yield* db`SELECT 1 FROM sqlite_master WHERE type='table' AND name='mac_routing_trial'`;
  if (!table) return null;
  const trial = yield* load(db);
  if (
    !trial ||
    !active(trial) ||
    trial.until <= now ||
    trial.project !== project ||
    trial.agent !== agent ||
    trial.category !== category
  )
    return null;
  const [policy] = yield* db`SELECT 1 FROM mac_task_routing WHERE revision=${trial.revision}`;
  if (!policy) return null;
  if (trial.state === "observing" && trial.issued >= 6) return null;
  return trial;
});
export const claimTrial = Effect.fn("routing.reserve")(function* (db: DB, trial: RoutingTrial) {
  const next = { ...trial, issued: trial.issued + 1 };
  const saved = yield* db`UPDATE mac_routing_trial SET body=${yield* encode(next)}
    WHERE id=1 AND body=${yield* encode(trial)}
    AND EXISTS(SELECT 1 FROM mac_task_routing WHERE revision=${trial.revision}) RETURNING id`;
  return saved.length === 1;
});
