// @effect-diagnostics nodeBuiltinImport:off -- Extract executable basenames without persisting process arguments.
import { collectProcesses } from "./AgentReadings.ts";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { basename } from "node:path";
import { totalmem } from "node:os";
import { forkParked } from "../serverActivation.ts";
import { WorkerRegistry } from "./InternalWorkers.ts";
import {
  activityRecorder,
  workerHealth,
  recordReliability,
  sampleInterval,
} from "./Reliability.ts";
import {
  execute,
  macResources,
  macSnapshot,
  sampleMac,
  setForeground,
  workspaceHold,
} from "./MacResources.ts";

type Process = {
  id: number;
  parent: number;
  identity: string;
  command: string;
  cpu: number;
  rss: number;
  state: string;
};
let known = new Map<string, number>();
let summary = { processes: 0, busy: 0, orphans: 0, otherEngines: 0, stopped: 0 };
let processAt = 0;
let treeRss = 0;
let runs = { active: 0, queued: 0, silent: 0 };
let workers = { lost: 0, stale: 0, failed: 0, paused: 0 };
let lastRunAt = 0;
export function monitorSnapshot() {
  return { runs, workers, summary, processAt, lastRunAt };
}
async function processTable() {
  const { stdout } = await execute(
    "/bin/ps",
    ["-U", String(process.getuid!()), "-o", "pid=,ppid=,lstart=,%cpu=,rss=,state=,comm="],
    { timeout: 3000, maxBuffer: 2 ** 21, env: { LC_ALL: "C" } },
  );
  const rows: Process[] = [];
  for (const line of stdout.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.{24})\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(.+)$/);
    if (!m) continue;
    rows.push({
      id: Number(m[1]),
      parent: Number(m[2]),
      identity: [m[1], m[3], m[7]].join("|"),
      cpu: Number(m[4]),
      rss: Number(m[5]) * 1024,
      state: m[6]!,
      command: m[7]!,
    });
  }
  const owned = new Set([process.pid]);
  for (let round = 0; round < 20; round++) {
    const size = owned.size;
    for (const row of rows) if (owned.has(row.parent)) owned.add(row.id);
    if (size === owned.size) break;
  }
  const tracked = new Map<string, number>();
  const next = { processes: 0, busy: 0, orphans: 0, otherEngines: 0, stopped: 0 };
  for (const row of rows) {
    if (
      row.command === process.execPath &&
      row.id !== process.pid &&
      rows.some((p) => p.id === row.parent && basename(p.command) === "orbit")
    )
      next.otherEngines++;
    const before = known.get(row.identity);
    if (row.parent === 1 && before !== undefined && !owned.has(row.id)) {
      tracked.set(row.identity, -1);
      if (before === -1) next.orphans++;
    }
    if (!owned.has(row.id) || row.command === "/bin/ps") continue;
    next.processes++;
    const count = row.cpu > 95 || row.rss > totalmem() * 0.2 ? Math.max(0, before ?? 0) + 1 : 0;
    if (count >= 3) next.busy++;
    if (/^[TZ]/.test(row.state)) next.stopped++;
    tracked.set(row.identity, count);
  }
  if (rows.some((p) => p.id === process.pid)) {
    treeRss = rows.reduce(
      (bytes, row) => bytes + (owned.has(row.id) && row.command !== "/bin/ps" ? row.rss : 0),
      0,
    );
    collectProcesses(rows,owned);
    known = tracked;
    summary = next;
    processAt = DateTime.toEpochMillis(DateTime.nowUnsafe());
  }
}
export const startMacMonitor = Effect.fn("mac.resources")(function* () {
  if (!macResources) return;
  const db = yield* SqlClient.SqlClient;
  const registry = yield* WorkerRegistry;
  let rounds = 0;
  const started = yield* Clock.currentTimeMillis;
  const activity = activityRecorder(db, started);
  let recorded = 0;
  const tick = Effect.gen(function* () {
    yield* Effect.promise(() => sampleMac());
    if (rounds++ % 3 === 0) yield* Effect.promise(() => processTable().catch(() => {}));
    const { local, remote, provider, ...health } = workerHealth(
      registry ? yield* registry.current : [],
    );
    workers = health;
    const active = yield* db<{ status: string; agent: number; silent: number }>`
    SELECT r.status, (EXISTS(SELECT 1 FROM task_runs b WHERE b.thread_id=r.thread_id)
      OR EXISTS(SELECT 1 FROM orchestration_v2_projection_subagents a WHERE a.child_thread_id=r.thread_id)) AS agent,
      (r.status='running' AND unixepoch(coalesce((SELECT e.occurred_at FROM orchestration_v2_events e WHERE e.run_id=r.run_id ORDER BY sequence DESC LIMIT 1),r.requested_at))<unixepoch()-1800) AS silent
    FROM orchestration_v2_projection_runs r WHERE r.completed_at IS NULL AND r.status IN ('starting','running','waiting','preparing','queued')`;
    runs = {
      active: active.filter((r) => r.agent && r.status !== "queued").length,
      queued: active.filter((r) => r.status === "queued").length,
      silent: active.filter((r) => r.silent).length,
    };
    lastRunAt = yield* Clock.currentTimeMillis;
    setForeground(active.some((r) => !r.agent && r.status !== "waiting" && r.status !== "queued"));
    yield* activity(lastRunAt, { ...runs, failed: workers.failed, local, remote, provider }).pipe(
      Effect.ignoreCause(),
    );
    if (!recorded || lastRunAt < recorded || lastRunAt - recorded >= sampleInterval) {
      const mac = macSnapshot();
      const fresh = processAt && lastRunAt >= processAt && lastRunAt - processAt < 60_000;
      const at = lastRunAt;
      yield* recordReliability(db, {
        at,
        started,
        rss: process.memoryUsage.rss(),
        treeRss: fresh ? treeRss : null,
        cpu: mac.stale ? null : mac.percent,
        pressure: mac.stale ? null : mac.level,
        active: runs.active,
        queued: runs.queued,
        quiet: runs.silent,
        missing: workers.lost,
        failed: workers.failed,
        orphans: fresh ? summary.orphans : null,
        engines: fresh ? summary.otherEngines : null,
        diskHolds: mac.diskHolds,
      }).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            recorded = at;
          }),
        ),
        Effect.ignoreCause(),
      );
    }
    if (rounds % 6 === 1) {
      const roots = yield* db<{
        workspace_root: string;
      }>`SELECT DISTINCT workspace_root FROM projection_projects WHERE deleted_at IS NULL AND archived_at IS NULL AND workspace_root LIKE '/Volumes/%' LIMIT 64`;
      for (const { workspace_root } of roots)
        yield* Effect.promise(() => workspaceHold(workspace_root));
    }
  });
  yield* forkParked(
    tick.pipe(Effect.ignoreCause(), Effect.andThen(Effect.sleep("10 seconds")), Effect.forever),
  );
});
