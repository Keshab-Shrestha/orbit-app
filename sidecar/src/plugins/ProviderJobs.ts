// @effect-diagnostics nodeBuiltinImport:off -- This optional adapter owns a loopback-only listener and durable local policy.
import { createServer } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, rmdirSync } from "node:fs";
import { marker, turnStartsPaused } from "./TurnPolicy.ts";
import { CommandId, ProjectId, RunId, ThreadId } from "@orbit/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { readPrivateFile } from "../background/privateEndpoint.ts";

type Driver = "opencode" | "codex";
type Run = {
  run_id: string;
  thread_id: string;
  project_id: string;
  provider: Driver;
  status: string;
};
// Keep provider identities independent of the process lease. Never keep the
// adapter credential or any user message in this table.
export const providerLedger = Effect.fn("Fleet.providerLedger")(function* () {
  const db = yield* SqlClient.SqlClient;
  yield* db`CREATE TABLE IF NOT EXISTS mac_provider_jobs(
    binding TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL, runtime TEXT,
    seen INTEGER NOT NULL, stop_request TEXT)`;
  yield* db`DELETE FROM mac_provider_jobs WHERE runtime IS NOT NULL AND seen < unixepoch()-604800
    AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs a WHERE a.run_id=mac_provider_jobs.runtime
    AND a.status IN ('starting','running','waiting'))`;
  const lease = randomUUID();
  const identity = Effect.fn("Fleet.identity")(function* (driver: Driver, run?: Run) {
    const [row] = yield* db<{ id: string }>`INSERT INTO mac_provider_jobs(binding,id,runtime,seen)
      VALUES(json_array(${driver},${run?.project_id??null},${run?.thread_id??null},${run?.run_id??null}),${randomUUID()},${run?.run_id ?? null},unixepoch())
      ON CONFLICT(binding) DO UPDATE SET seen=excluded.seen RETURNING id`;
    return row!.id;
  });
  const claim = Effect.fn("Fleet.claimStop")(function* (id: string, request: string) {
    const rows = yield* db`UPDATE mac_provider_jobs SET stop_request=${request}
      WHERE id=${id} AND runtime IS NOT NULL AND stop_request IS NULL
      AND EXISTS (SELECT 1 FROM orchestration_v2_projection_runs a
        JOIN orchestration_v2_projection_threads t ON t.thread_id=a.thread_id AND t.deleted_at IS NULL
        JOIN projection_projects p ON p.project_id=t.project_id AND p.deleted_at IS NULL
        WHERE a.run_id=mac_provider_jobs.runtime AND mac_provider_jobs.binding=json_array(a.provider,t.project_id,a.thread_id,a.run_id)
        AND a.status IN ('starting','running','waiting')) RETURNING id`;
    return rows.length === 1;
  });
  const results = db<{
    id: string;
    driver: Driver;
    status: string;
  }>`SELECT j.id,r.provider AS driver,
    CASE WHEN r.status IN ('interrupted','cancelled') THEN 'stopped' ELSE r.status END AS status
    FROM mac_provider_jobs j JOIN orchestration_v2_projection_runs r ON r.run_id=j.runtime
    JOIN orchestration_v2_projection_threads t ON t.thread_id=r.thread_id AND t.deleted_at IS NULL
    WHERE r.status IN ('completed','failed','interrupted','cancelled') AND j.seen>=unixepoch()-604800
    AND j.binding=json_array(r.provider,t.project_id,r.thread_id,r.run_id)
    ORDER BY r.completed_at DESC,j.rowid DESC LIMIT 62`;
  const unresolved = db<{ id: string }>`SELECT j.id FROM mac_provider_jobs j
    JOIN orchestration_v2_projection_runs r ON r.run_id=j.runtime
    WHERE j.stop_request IS NOT NULL AND r.status IN ('starting','running','waiting')`;
  return { identity, claim, results, lease, unresolved };
});

// Publish only opaque IDs. A stop is bound to one run, never a whole CLI or OS process.
export const serveProviderJobs = Effect.fn("Fleet.providerJobs")(function* (dir: string) {
  const settings = yield* Effect.try({
    try: () => readPrivateFile(dir, "provider-jobs.json"),
    catch: () => "invalid configuration",
  }).pipe(
    Effect.catch(() =>
      Effect.logWarning("Cannot read provider-jobs.json").pipe(Effect.as(undefined)),
    ),
  );
  if (settings === undefined) return;
  const { port, token } = (settings ?? {}) as { port: number; token: string };
  if (
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    typeof token !== "string" ||
    !/^[a-f0-9]{64}$/.test(token)
  )
    return yield* Effect.logWarning("Invalid provider-jobs.json");
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagementService;
  const auth = Buffer.from("Bearer " + token);
  const ledger = process.platform === "darwin" ? yield* providerLedger() : null;
  const starts = yield* Effect.forEach(["codex", "opencode"] as const, (driver) =>
    Effect.gen(function* () {
      return {
        driver,
        id: ledger ? yield* ledger.identity(driver) : randomUUID(),
        revision: 1,
        paused: turnStartsPaused(dir, driver),
      };
    }),
  );
  const live = new Map<string, { id: string; run: Run; busy: boolean }>();
  const gateView = (gate: (typeof starts)[number]) => ({
    id: gate.id,
    lease: ledger?.lease,
    revision: gate.revision,
    driver: gate.driver,
    role: "starts",
    status: gate.paused ? "paused" : "running",
    actions: [gate.paused ? "resume" : "pause"],
  });
  const runView = (row: { id: string; run: Run }, status = "running") => ({
    id: row.id,
    lease: ledger?.lease,
    revision: status === "running" ? 1 : 2,
    driver: row.run.provider,
    role: "turn",
    status,
    actions: status === "running" ? ["stop"] : [],
  });
  const outcome = async (run: Run) => {
    const [row] = await runPromise(sql<{
      status: string;
    }>`SELECT status FROM orchestration_v2_projection_runs
      WHERE run_id=${run.run_id} AND thread_id=${run.thread_id} AND provider=${run.provider}`);
    if (!row) throw Error();
    return row.status === "interrupted" || row.status === "cancelled" ? "stopped" : row.status;
  };
  async function list() {
    const rows =
      await runPromise(sql<Run>`SELECT r.run_id,r.thread_id,r.provider,r.status,t.project_id
      FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_threads t ON t.thread_id=r.thread_id
      WHERE r.provider IN ('codex','opencode') AND r.status IN ('starting','running','waiting')
      ORDER BY r.requested_at LIMIT 62`);
    for (const run of rows)
      if (!live.has(run.run_id)) {
        const id = ledger ? await runPromise(ledger.identity(run.provider, run)) : randomUUID();
        if (!live.has(run.run_id)) live.set(run.run_id, { run, id, busy: false });
      }
    const pending = new Set(ledger ? (await runPromise(ledger.unresolved)).map((r) => r.id) : []);
    const jobs: unknown[] = starts.map(gateView);
    for (const [key, row] of live) {
      if (rows.some((r) => r.run_id === key))
        jobs.push(
          pending.has(row.id) ? { ...runView(row), actions: [], uncertain: true } : runView(row),
        );
      else {
        const status = await outcome(row.run);
        if (["completed", "failed", "stopped"].includes(status)) {
          if (jobs.length < 64) {
            jobs.push(runView(row, status));
            live.delete(key);
          }
        } else jobs.push(runView(row));
      }
    }
    if (ledger && jobs.length < 64) {
      const shown = new Set(jobs.map((job) => (job as { id: string }).id));
      for (const result of await runPromise(ledger.results)) {
        if (jobs.length >= 64) break;
        if (!shown.has(result.id))
          jobs.push({ ...result, lease: ledger.lease, revision: 2, role: "turn", actions: [] });
      }
    }
    return jobs;
  }
  async function handle(body: Record<string, unknown>) {
    if (body.version !== 1) throw Error();
    if (body.op === "list") return list();
    if (
      body.op !== "control" ||
      (ledger !== null && ledger.lease !== body.lease) ||
      typeof body.requestId !== "string" ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(body.requestId)
    )
      throw Error();
    const gate = starts.find((g) => g.id === body.id);
    if (gate) {
      if (body.revision !== gate.revision || body.action !== (gate.paused ? "resume" : "pause"))
        throw Error();
      if (gate.paused) rmdirSync(marker(dir, gate.driver));
      else mkdirSync(marker(dir, gate.driver), { mode: 0o700 });
      gate.paused = !gate.paused;
      gate.revision++;
      return [gateView(gate)];
    }
    const row = [...live.values()].find((r) => r.id === body.id);
    if (!row || row.busy || body.action !== "stop" || body.revision !== 1) throw Error();
    row.busy = true;
    try {
      const { project_id, thread_id, run_id } = row.run;
      if (ledger && !(await runPromise(ledger.claim(row.id, body.requestId)))) throw Error();
      await runPromise(
        threads.interruptThread({
          commandId: CommandId.make("fleet:interrupt:" + row.id + ":" + body.requestId),
          projectId: ProjectId.make(project_id),
          threadId: ThreadId.make(thread_id),
          runId: RunId.make(run_id),
        }),
      );
      for (let i = 0; i < 24; i++) {
        if ((await outcome(row.run)) === "stopped") return [runView(row, "stopped")];
        await runPromise(Effect.sleep("100 millis"));
      }
      throw Error();
    } finally {
      row.busy = false;
    }
  }
  const server = createServer({ requestTimeout: 5000 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const supplied = Buffer.from(req.headers.authorization ?? "");
    if (supplied.length !== auth.length || !timingSafeEqual(supplied, auth))
      return res.writeHead(403).end();
    if (req.method !== "POST" || req.url !== "/v1/jobs") return res.writeHead(404).end();
    try {
      let text = "";
      for await (const part of req) {
        text += part;
        if (text.length > 2048) return res.writeHead(413).end();
      }
      const jobs = await handle(JSON.parse(text));
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ version: 1, jobs }));
    } catch {
      res.writeHead(409).end();
    }
  });
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      server.on(
        "error",
        () => void runPromise(Effect.logWarning("Orbit provider job adapter unavailable")),
      );
      server.listen(port, "127.0.0.1");
      return server;
    }),
    (s) =>
      Effect.sync(() => {
        s.close();
        s.closeAllConnections();
      }),
  );
});
