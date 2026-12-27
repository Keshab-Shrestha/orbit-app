// @effect-diagnostics nodeBuiltinImport:off -- durable Mac reservation before provider dispatch.
import { mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { hashTelemetryId } from "@orbit/shared/telemetryId";
import type { WorkerControl } from "@orbit/contracts";
import { randomUuidV4 } from "@orbit/provider-core/server/randomUuid";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { WorkerRegistry, type makeRegistry } from "../background/InternalWorkers.ts";
import { endpoint, post, readPrivateFile, type Endpoint } from "../background/privateEndpoint.ts";
import { forkParked } from "../serverActivation.ts";

type Adapter = Endpoint & { name: string };
type Registry = ReturnType<typeof makeRegistry>;
type Update = ReturnType<Registry["trackProcess"]>;
const identifier = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_.:-]{1,100}$/));
const label = Schema.String.check(Schema.isPattern(/^[\p{L}\p{N} _-]{1,48}$/u));
const Job = Schema.Struct({
  lease: Schema.optional(identifier),
  label: Schema.optional(label),
  parent: Schema.optional(label),
  id: identifier,
  uncertain: Schema.optional(Schema.Boolean),
  driver: Schema.optional(Schema.Literals(["codex", "opencode"])),
  role: Schema.optional(Schema.Literals(["starts", "turn"])),
  revision: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
  status: Schema.Literals(["running", "paused", "completed", "failed", "stopped"]),
  actions: Schema.Array(Schema.Literals(["pause", "resume", "stop"])),
  detached: Schema.optional(Schema.Boolean),
  groupChildren: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 31 }))),
  progress: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 102 }))),
});
type Job = typeof Job.Type;
const decode = Schema.decodeUnknownSync(
  Schema.Struct({
    version: Schema.Literal(1),
    jobs: Schema.Array(Job),
  }),
);

function adapters(dir: string): Adapter[] {
  const raw = readPrivateFile(dir, "remote-plugins.json");
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 16) throw Error("Invalid plugin adapter list");
  const seen = new Set<string>();
  return raw.map((entry) => {
    const service = endpoint(entry);
    const name = entry.name;
    if (
      typeof name !== "string" ||
      !/^[\p{L}\p{N} _-]{1,50}$/u.test(name) ||
      !name.trim() ||
      seen.has(service.endpoint) ||
      seen.has(name.trim().toLowerCase())
    )
      throw Error("Invalid adapter");
    seen.add(service.endpoint);
    seen.add(name.trim().toLowerCase());
    return { ...service, name: name.trim() };
  });
}

// A provider controls its own jobs. Orbit accepts no executable, PID, URL or
// arbitrary command from the response. Each action targets one observed revision.
export function remoteJobs(
  service: Adapter,
  registry: Registry,
  now: () => number,
  nonce: () => string,
  stateDir?: string,
) {
  type Live = {
    job: Job;
    update: Update;
    revision: string;
    busy: boolean;
    lost: boolean;
    missingSince?: number;
  };
  const active = new Map<string, Live>();
  const pending = new Map<string, { lease: string | null; revision: number }>();
  const root = stateDir ? join(stateDir, "remote-pending") : undefined;
  const marker = (job: Job) =>
    createHash("sha256")
      .update(JSON.stringify([service.endpoint, service.name, job.id, job.driver, job.role]))
      .digest("hex");
  function reserve(job: Job) {
    const record = { lease: job.lease ?? null, revision: job.revision };
    if (root) {
      mkdirSync(root, { recursive: true, mode: 0o700 });
      writeFileSync(join(root, marker(job)), JSON.stringify(record), { flag: "wx", mode: 0o600 });
    }
    pending.set(job.id, record);
  }
  function reconciled(job: Job) {
    try {
      const record = pending.get(job.id) ?? (root ? readPrivateFile(root, marker(job)) : undefined);
      if (record === undefined) return true;
      const old = Schema.decodeUnknownSync(
        Schema.Struct({ lease: Schema.NullOr(identifier), revision: Schema.Int }),
      )(record);
      if (old.lease !== null && !job.lease) return false;
      if (old.lease === (job.lease ?? null) && job.revision <= old.revision) return false;
      if (root) unlinkSync(join(root, marker(job)));
      pending.delete(job.id);
      return true;
    } catch {
      return false;
    }
  }
  // A job can start and finish between polls. Materialize its final state once.
  const ended = new Set<string>();
  const shutdown = new AbortController();
  let epoch = 0;
  const lose = (row: Live) => {
    row.lost = true;
    row.update("offline");
  };
  let initialInventory = true;
  const accept = (job: Job, initial = false) => {
    let row = active.get(job.id);
    const reattached = row && job.lease !== undefined && row.job.lease !== job.lease;
    if (
      row &&
      ((!reattached && job.revision < row.job.revision) ||
        (row.job.lease !== undefined && !job.lease) ||
        job.label !== row.job.label ||
        job.parent !== row.job.parent ||
        job.detached !== row.job.detached ||
        job.driver !== row.job.driver ||
        job.role !== row.job.role)
    ) {
      lose(row);
      return;
    }
    const terminal = job.status !== "running" && job.status !== "paused";
    if (ended.has(job.id)) return;
    if (row && !reattached && terminal && job.revision === row.job.revision) {
      lose(row);
      return;
    }
    if (!row) {
      const revision = nonce();
      const update = registry.trackProcess(
        job.driver && job.role
          ? (job.driver === "codex" ? "Codex" : "OpenCode") + " · " + service.name
          : [job.detached ? "Detached" : null, service.name, job.parent, job.label]
              .filter(Boolean)
              .join(" · "),
        (action) => void control(job.id, action),
        now,
        revision,
        true,
        true,
        job.driver ? job.role : undefined,
        JSON.stringify([service.endpoint, service.name, job.driver, job.role, job.id]),
        initial && terminal && !job.uncertain,
      );
      row = { job, update, revision, busy: false, lost: false };
      active.set(job.id, row);
    }
    delete row.missingSince;
    if (reattached) lose(row);
    if (job.uncertain || !reconciled(job)) {
      lose(row);
      return;
    }
    if (job.status !== "running" && job.status !== "paused") {
      row.update(job.status);
      active.delete(job.id);
      ended.add(job.id);
      if (ended.size > 512) ended.delete(ended.values().next().value!);
      return;
    }
    if (
      !reattached &&
      job.revision === row.job.revision &&
      (job.status !== row.job.status || job.actions.join() !== row.job.actions.join())
    ) {
      lose(row);
      return;
    }
    if (
      row.lost ||
      job.revision !== row.job.revision ||
      job.groupChildren !== row.job.groupChildren
    )
      row.revision = nonce();
    row.job = job;
    row.lost = false;
    row.update({
      paused: job.status === "paused",
      actions: job.actions,
      revision: row.revision,
      ...(job.groupChildren === undefined ? {} : { groupChildren: job.groupChildren }),
      ...(job.progress === undefined ? {} : { progress: job.progress }),
    });
  };
  async function control(id: string, action: WorkerControl["action"]) {
    const row = active.get(id);
    if (!row || row.busy || row.lost || !row.job.actions.includes(action)) return;
    row.busy = true;
    epoch++;
    try {
      reserve(row.job);
      const response = decode(
        await post(
          service,
          {
            version: 1,
            op: "control",
            id,
            action,
            ...(row.job.lease ? { lease: row.job.lease } : {}),
            revision: row.job.revision,
            requestId: nonce(),
          },
          shutdown.signal,
        ),
      );
      const [job] = response.jobs;
      if (job?.lease !== row.job.lease) throw Error("Provider session changed");
      // A failed terminal status is still a confirmed observation. Losing contact
      // here would obscure the provider's actual outcome until the next poll.
      if (
        response.jobs.length === 1 &&
        job &&
        job.id === id &&
        !job.uncertain &&
        job.revision > row.job.revision &&
        (job.status === "failed" || job.status === "completed" || job.status === "stopped")
      ) {
        if (!shutdown.signal.aborted) accept(job);
        return;
      }
      if (
        response.jobs.length !== 1 ||
        !job ||
        job.id !== id ||
        job.uncertain ||
        job.revision <= row.job.revision ||
        job.status !== ({ pause: "paused", resume: "running", stop: "stopped" } as const)[action]
      )
        throw Error("Unconfirmed remote job change");
      if (!shutdown.signal.aborted) accept(job);
    } catch {
      lose(row);
    } finally {
      row.busy = false;
      epoch++;
    }
  }
  let polling = 0;
  async function poll(signal?: AbortSignal) {
    const request = ++polling;
    const generation = epoch;
    try {
      const { jobs } = decode(
        await post(
          service,
          { version: 1, op: "list" },
          signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal,
        ),
      );
      if (request !== polling || generation !== epoch || shutdown.signal.aborted) return;
      const ids = new Set(jobs.map((job) => job.id));
      if (jobs.length > 64 || ids.size !== jobs.length) throw Error("Invalid job list");
      for (const [id, row] of active) {
        if (!ids.has(id) && !row.busy) {
          // Short inventory gaps are common while an adapter restores its jobs.
          // Keep identity, revoke controls immediately and never replay a request.
          row.missingSince ??= now();
          if (now() - row.missingSince < 60_000 && active.size <= 128) {
            lose(row);
            continue;
          }
          row.update("disconnected");
          active.delete(id);
        }
      }
      for (const job of jobs) if (!active.get(job.id)?.busy) accept(job, initialInventory);
      initialInventory = false;
    } catch {
      if (request === polling && generation === epoch && !shutdown.signal.aborted)
        for (const row of active.values()) if (!row.busy) lose(row);
      throw Error("Remote plugin status unavailable");
    }
  }
  return {
    poll,
    close() {
      shutdown.abort();
      for (const row of active.values()) row.update("disconnected");
      active.clear();
    },
  };
}

export const monitorRemotePlugins = Effect.fn("Plugins.monitorRemote")(function* (dir: string) {
  const registry = yield* WorkerRegistry;
  if (!registry) return;
  const services = yield* Effect.try({
    try: () => adapters(dir),
    catch: () => "Invalid adapter configuration",
  }).pipe(
    Effect.catch(() =>
      Effect.logWarning("Cannot load remote-plugins.json").pipe(Effect.as([] as Adapter[])),
    ),
  );
  const clock = yield* Clock.Clock;
  for (const service of services) {
    const prefix = yield* randomUuidV4;
    let serial = 0;
    const monitor = yield* Effect.acquireRelease(
      Effect.sync(() =>
        remoteJobs(
          service,
          registry,
          () => clock.currentTimeMillisUnsafe(),
          () => prefix + "-" + ++serial,
          process.platform === "darwin" ? dir : undefined,
        ),
      ),
      (instance) => Effect.sync(() => instance.close()),
    );
    const worker = yield* registry.register(
      "remote-adapter-" + hashTelemetryId(service.endpoint).slice(0, 20),
      "Plugin monitor · " + service.name,
      "periodic",
    );
    const tick = worker.wrap(Effect.tryPromise({ try: monitor.poll, catch: () => "unavailable" }));
    yield* forkParked(
      tick.pipe(Effect.ignore, Effect.andThen(Effect.sleep("5 seconds")), Effect.forever),
    );
  }
});
