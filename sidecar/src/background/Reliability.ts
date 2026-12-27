import type { InternalWorker } from "@orbit/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

export function failedWorker(worker: {
  id: string;
  paused: boolean;
  running: boolean;
  outcome: string;
}) {
  return (
    !worker.id.startsWith("previous-plugin-") &&
    !worker.paused &&
    !worker.running &&
    worker.outcome === "failed"
  );
}

export const sampleInterval = 300_000;
export const windowSize = 7 * 24 * 60 * 60 * 1000;
export type ReliabilitySample = {
  at: number;
  started: number;
  rss: number;
  treeRss: number | null;
  cpu: number | null;
  pressure: string | null;
  active: number;
  queued: number;
  quiet: number;
  missing: number;
  failed: number;
  orphans: number | null;
  engines: number | null;
  diskHolds: number;
};

export const recordReliability = Effect.fn("mac.reliability")(function* (
  db: SqlClient.SqlClient,
  s: ReliabilitySample,
) {
  yield* db.withTransaction(
    Effect.gen(function* () {
      yield* db`CREATE TABLE IF NOT EXISTS mac_reliability (
      at INTEGER PRIMARY KEY, started INTEGER NOT NULL, rss INTEGER NOT NULL,
      tree_rss INTEGER, cpu REAL, pressure TEXT, active INTEGER NOT NULL, queued INTEGER NOT NULL,
      quiet INTEGER NOT NULL, missing INTEGER NOT NULL, failed INTEGER NOT NULL,
      orphans INTEGER, engines INTEGER, disk_holds INTEGER NOT NULL
    )`;
      yield* db`INSERT OR IGNORE INTO mac_reliability VALUES (
      ${s.at},${s.started},${s.rss},${s.treeRss},${s.cpu},${s.pressure},${s.active},${s.queued},
      ${s.quiet},${s.missing},${s.failed},${s.orphans},${s.engines},${s.diskHolds}
    )`;
      yield* db`DELETE FROM mac_reliability WHERE at < ${s.at - windowSize - 2 * sampleInterval}
      OR at > ${s.at} OR at < (SELECT at FROM mac_reliability ORDER BY at DESC LIMIT 1 OFFSET 2303)`;
    }),
  );
});

export function workerHealth(
  list: readonly Pick<
    InternalWorker,
    | "id"
    | "running"
    | "paused"
    | "outcome"
    | "progressStale"
    | "contactLost"
    | "remoteActions"
    | "providerRole"
  >[],
) {
  const counts = { lost: 0, stale: 0, failed: 0, paused: 0, local: 0, remote: 0, provider: 0 };
  for (const worker of list) {
    if (failedWorker(worker)) counts.failed++;
    if (worker.paused) counts.paused++;
    if (!worker.running) continue;
    if (worker.progressStale) counts.stale++;
    if (!worker.contactLost) continue;
    counts.lost++;
    if (worker.remoteActions !== undefined) counts.remote++;
    else if (worker.providerRole) counts.provider++;
    else counts.local++;
  }
  return counts;
}

export type ActivitySample = {
  active: number;
  queued: number;
  silent: number;
  failed: number;
  local: number;
  remote: number;
  provider: number;
};

export function activityRecorder(db: SqlClient.SqlClient, started: number) {
  let prior: string | undefined;
  let lastTick = 0;
  let lastWrite = 0;
  return Effect.fn("mac.activity")(function* (at: number, s: ActivitySample) {
    const key = [s.active, s.queued, s.silent, s.failed, s.local, s.remote, s.provider].join(",");
    const continuous = at >= lastTick && at - lastTick < 60_000;
    if (continuous && prior === key && at - lastWrite < sampleInterval) {
      lastTick = at;
      return;
    }
    yield* db.withTransaction(
      Effect.gen(function* () {
        if (prior === undefined)
          yield* db`CREATE TABLE IF NOT EXISTS mac_reliability_events (
        at INTEGER PRIMARY KEY, started INTEGER NOT NULL, active INTEGER NOT NULL, queued INTEGER NOT NULL,
        quiet INTEGER NOT NULL, failed INTEGER NOT NULL, local INTEGER NOT NULL, remote INTEGER NOT NULL,
        provider INTEGER NOT NULL, interrupted INTEGER NOT NULL)`;
        yield* db`INSERT OR REPLACE INTO mac_reliability_events VALUES (
        ${at},${started},${s.active},${s.queued},${s.silent},${s.failed},${s.local},${s.remote},
        ${s.provider},${prior !== undefined && !continuous ? 1 : 0})`;
        yield* db`DELETE FROM mac_reliability_events WHERE at < ${at - windowSize}`;
        if (at < lastTick || prior === undefined)
          yield* db`DELETE FROM mac_reliability_events WHERE at > ${at}`;
      }),
    );
    prior = key;
    lastTick = lastWrite = at;
  });
}
