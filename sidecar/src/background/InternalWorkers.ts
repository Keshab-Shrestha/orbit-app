import { deferWorker } from "./MacResources.ts";
import * as DateTime from "effect/DateTime";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- One-way decision fingerprints exclude session data from disk.
import { createHash } from "node:crypto";
import {
  WorkerAttempt, InternalWorker as WorkerSchema,
  availableWorkerActions,
  WorkerEvent as EventSchema,
} from "@orbit/contracts";
import * as Schema from "effect/Schema";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Synchronous policy filesystem operations keep the revision check, durable change and registry update indivisible.
import { readFileSync, writeFileSync, renameSync, mkdirSync, rmdirSync, statSync } from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Synchronous policy filesystem operations keep the revision check, durable change and registry update indivisible.
import { join } from "node:path";
import { randomUuidV4 } from "@orbit/provider-core/server/randomUuid";
import * as Clock from "effect/Clock";
import type {
  InternalWorker,
  WorkerControl,
  WorkerControlResult,
  WorkerEvent,
} from "@orbit/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { forkParked } from "../serverActivation.ts";

// Keep only policy changes and health transitions. Normal ticks never flood the timeline.
function transitionEvents(worker: InternalWorker, kind: WorkerEvent["kind"], at: number) {
  return [{ kind, at }, ...worker.events].slice(0, 12);
}

// Owned by one server layer. Control revisions change only on lifecycle or policy
// changes, so routine ticks cannot invalidate a preview or a spoken selection.
// A directory entry is the policy. Atomic create/remove avoids partial JSON and
// read-modify-write races between workers. Only server-defined IDs reach disk.
export function makeRegistry(stateDir?: string) {
  const root = stateDir ? join(stateDir, "paused-workers") : undefined;
  const marker = (id: string) => join(root!, Buffer.from(id).toString("hex"));
  function restored(id: string) {
    if (!root) return false;
    try {
      return statSync(marker(id), { throwIfNoEntry: false }) !== undefined;
    } catch {
      // If policy cannot be read, never silently restart scheduled work.
      return true;
    }
  }
  const history = stateDir ? join(stateDir, "worker-history") : undefined;
  function historyPath(id: string) {
    return join(history!, Buffer.from(id).toString("hex") + ".json");
  }
  function previousEvents(id: string): readonly WorkerEvent[] {
    if (!history) return [];
    try {
      return Schema.decodeUnknownSync(Schema.Array(EventSchema))(
        JSON.parse(readFileSync(historyPath(id), "utf8")),
      ).slice(0, 11);
    } catch {
      return [];
    }
  }
  // Persist bounded diagnostics only. An archived instance never owns a live handle.
  const archive = new Map<string, InternalWorker>();
  function persist(file: string, value: unknown) {
    if (!history) return;
    try {
      mkdirSync(history, { recursive: true, mode: 0o700 });
      const dest = join(history, file);
      writeFileSync(dest + ".tmp", JSON.stringify(value), { mode: 0o600 });
      renameSync(dest + ".tmp", dest);
    } catch {
      // Lifecycle ownership stays with the running worker.
    }
  }
  function readLog(file: string): unknown {
    if (!history) return [];
    try {
      return JSON.parse(readFileSync(join(history, file), "utf8"));
    } catch {
      return [];
    }
  }
  function attemptFile(id:string){return "controls-"+Buffer.from(id).toString("hex")+".json"}
  function loadAttempts(id:string){
    try{return Schema.decodeUnknownSync(Schema.Array(WorkerAttempt))(readLog(attemptFile(id))).slice(0,12)}
    catch{return []}
  }
  // Match provider history using a one-way reference, never a local ordinal.
  // This index carries no control capability or approval across a restart.
  const remoteHistory=new Map<string,string>();
  function archiveProcess(worker: InternalWorker) {
    if (!history) return;
    const id = remoteHistory.get(worker.id) ?? ("previous-plugin-" + worker.lastStart + "-" + worker.id);
    archive.delete(id);
    archive.set(id, {
      id,
      ...(worker.remoteActions ? {remoteActions: []} : {}),
      ...(worker.providerRole ? {providerRole:worker.providerRole} : {}),
      name: (worker.remoteActions ? "Remote job " : "Plugin instance ") + worker.id.slice("plugin-process-".length) + " · " + DateTime.formatIso(DateTime.makeUnsafe(worker.lastStart!)),
      mode: "process",
      revision: id,
      running: false,
      paused: false,
      ...(worker.attempts ? {attempts:worker.attempts}:{}),
      ...(worker.lastControl ? {lastControl: worker.lastControl} : {}),
      lastStart: worker.lastStart,
      lastFinish: worker.lastFinish,
      outcome: worker.outcome,
      events: worker.events,
    });
    while (archive.size > 24) archive.delete(archive.keys().next().value!);
    persist("plugins.json", [...archive.values()]);
  }
  // If a host exits before the next observation, keep only a read-only
  // record of the request. Never reattach a handle based on a reused ordinal.
  function rememberDispatch(worker:InternalWorker,at:number){
    archiveProcess({...worker,running:false,lastFinish:at,outcome:"interrupted",
      events:transitionEvents(worker,"disconnected",at)});
  }
  function record(worker: InternalWorker, kind: WorkerEvent["kind"], at: number) {
    const events = transitionEvents(worker, kind, at);
    // Never replay a PID, command, or request payload. The pause marker is authoritative.
    if (history && worker.mode !== "process" && (worker.mode !== "request" || kind !== "started")) {
      try {
        mkdirSync(history, { recursive: true, mode: 0o700 });
        const dest = historyPath(worker.id);
        writeFileSync(dest + ".tmp", JSON.stringify(events), { mode: 0o600 });
        renameSync(dest + ".tmp", dest);
      } catch {
        /* Diagnostics must not interrupt work. */
      }
    }
    return events;
  }
  const entries = new Map<string, InternalWorker>();
  try {
    const saved = Schema.decodeUnknownSync(Schema.Array(WorkerSchema))(readLog("plugins.json"));
    for (const row of saved.slice(-24)) {
      if (
        row.mode !== "process" ||
        row.running ||
        !row.id.startsWith("previous-plugin-") ||
        !row.lastFinish
      )
        continue;
      archive.set(row.id, row);
      entries.set(row.id, { ...row, name: "Previous " + row.name });
    }
  } catch {
    /* An unreadable log cannot become a live process. */
  }
  // Control a connected launch, never an arbitrary OS process identifier.
  let membershipVersion = 0;
  const processes = new Map<string, (action: WorkerControl["action"]) => void>();
  const finished: string[] = [];
  const priorResults = new Set<string>();
  let sequence = 0;
  function trackProcess(
    name: string,
    send: (action: WorkerControl["action"]) => void,
    now: () => number,
    revision: string,
    canSuspend = false,
    remote = false,
    providerRole?: InternalWorker["providerRole"],
    providerIdentity?: string,
    alreadyFinished = false,
  ) {
    const id = "plugin-process-" + ++sequence;
    if (alreadyFinished) priorResults.add(id);
    const at = now();
    const key=remote&&providerIdentity?"previous-plugin-remote-"+createHash("sha256").update(providerIdentity).digest("hex"):undefined;
    const previous=key?archive.get(key):undefined;
    if(key){
      remoteHistory.set(id,key);
      entries.delete(key);
    }
    const recovered=previous?.events[0]?.kind==="disconnected"?previous.lastControl:undefined;
    entries.set(id, {
      ...(recovered&&previous?.attempts?{attempts:previous.attempts}:{}),
      ...(recovered?{lastControl:recovered}:{}),
      id,
      ...(providerRole ? {providerRole} : {}),
      name: providerRole ? name + (providerRole === "starts" ? " · New turns" : " · Turn " + sequence) : "Plugin " + name + (remote ? " · remote job " : " · instance ") + sequence,
      ...(remote ? {remoteActions:[]} : {}),
      mode: "process",
      decisionProtocol: 1,
      lastContact: at,
      canSuspend,
      paused: false,
      running: true,
      revision,
      lastStart: at,
      lastFinish: null,
      outcome: "none",
      // Restore observations only for the same external job. A new handle
      // always needs a fresh inventory and a fresh control decision.
      events: previous ? transitionEvents(previous, "started", at) : [{ at, kind: "started" }],
    });
    processes.set(id, send);
    return (
      kind:
        | { paused:boolean; actions: readonly WorkerControl["action"][]; revision:string; progress?:number; groupChildren?:number }
        | {groupChildren:number}
        | "offline"
        | "completed"
        | "failed"
        | "stopped"
        | "disconnected"
        | "paused"
        | "resumed"
        | "cooperative"
        | "heartbeat"
        | "unverified"
        | number,
    ) => {
      const current = entries.get(id);
      if (!current?.running) return;
      function observed(result:"paused"|"resumed"|"stopped"|"unverified"){
        const [latest,...prior]=current?.attempts??[];
        if(!latest||latest.result!=="dispatched")return {};
        const matches=latest.action==="stop"?result==="stopped":latest.action==="pause"?result==="paused":result==="resumed";
        return {attempts:[{...latest,result:matches?result:"unverified" as const},...prior]};
      }
      if (kind === "offline") {
        if (!current.contactLost) {
          const {transition:_transition,...rest}=current;
          entries.set(id,{...rest,...observed("unverified"),contactLost:true,revision:revision+"-lost-"+now(),
            events:record(current,"disconnected",now())});
        }
        return;
      }
      if (typeof kind==="object" && !("paused" in kind)) {
        const changed = current.groupChildren !== kind.groupChildren;
        entries.set(id, {...current, groupChildren:kind.groupChildren, groupSampleAt:now(),
          ...(changed ? {revision:revision+"-group-"+(++membershipVersion)} : {})});

        return;
      }
      if (typeof kind==="object") {
        const {transition:_transition,progress:_progress,groupChildren:_count,groupSampleAt:_sample,...rest}=current;
        const at=now();
        const event= current.contactLost ? "recovered" : current.paused!==kind.paused
          ? kind.paused ? "paused" : "resumed" : current.events[0]?.kind==="stopping" ? "recovered" : null;
        entries.set(id,{...rest,...observed(kind.paused?"paused":"resumed"),paused:kind.paused,lastContact:at,contactLost:false,
          revision:kind.revision,remoteActions:kind.actions,
          events:event?record(current,event,at):current.events,
          ...(kind.groupChildren===undefined?{}:{groupChildren:kind.groupChildren,groupSampleAt:at}),
          ...(kind.progress===undefined?{}:{progress:{at,value:kind.progress}})});
        return;
      }
      if (typeof kind==="number") {
        if (Number.isInteger(kind) && kind >= 0 && kind <= 102) {
          const at = now();
          entries.set(id, { ...current, ...(current.remoteActions ? {} : {lastContact: at}), progress: { at, value: kind } });
        }
        return;
      }
      if (kind === "cooperative") {
        entries.set(id, {...current, cooperative:true, revision:current.revision+"-adapter"});
        return;
      }
      if (kind === "heartbeat") {
        entries.set(id, { ...current, lastContact: now() });
        return;
      }
      if (kind === "paused" || kind === "resumed" || kind === "unverified") {
        if (!current.transition || current.transition === "unverified" || current.events[0]?.kind === "stopping") return;
        const { transition, ...rest } = current;
        if (kind === "unverified" || (kind === "paused") !== (transition === "pausing")) {
          entries.set(id, {
            ...rest,
            ...observed("unverified"),revision: current.revision + "-unknown",
            transition: "unverified",
          });
        } else {
          entries.set(id, {
            ...rest,
            ...observed(kind),revision: current.revision + "-ack",
            paused: kind === "paused",
            events: record(current, kind, now()),
          });
        }
        return;
      }
      processes.delete(id);
      const end = now();
      const { transition: _pending, ...ended } = current;
      entries.set(id, {
        ...ended,...observed(kind==="stopped"?"stopped":"unverified"),
        ...(current.remoteActions ? {contactLost: false, remoteActions: []} : {}),
        paused: false,
        running: false,
        revision: current.revision + "-ended",
        lastFinish: end,
        outcome: kind === "disconnected" || kind === "stopped" ? "interrupted" : kind,
        events: record(current, kind, end),
      });
      archiveProcess(entries.get(id)!);
      remoteHistory.delete(id);
      finished.push(id);
      if (finished.length > 24) {
        const expired = finished.shift()!;
        entries.delete(expired);
        priorResults.delete(expired);
      }
    };
  }
  const list = Effect.map(Clock.Clock, clock => {
    const now = clock.currentTimeMillisUnsafe();
    return [...entries.values()].map(worker => {
      if (worker.mode !== "process" || !worker.running) return worker;
      return {
        ...worker,
        contactLost: !!worker.contactLost || now - (worker.lastContact ?? 0) > 45_000,
        progressStale: !worker.paused && !!worker.progress && now - worker.progress.at > 60_000,
      };
    }).sort((a, b) => a.id.localeCompare(b.id));
  });
  const decisions = new Map<
    string,
    { key: string; expires: number; receipt?: WorkerControlResult }
  >();
  const receipts = new Map<string, number>();
  const savedReceipts = readLog("decisions.json");
  if (Array.isArray(savedReceipts))
    for (const row of savedReceipts.slice(-512)) {
      if (
        Array.isArray(row) &&
        typeof row[0] === "string" &&
        /^[a-f0-9]{64}$/.test(row[0]) &&
        Number.isSafeInteger(row[1])
      )
        receipts.set(row[0], row[1]);
    }
  // Resolve the authenticated actor at RPC dispatch. Never trust client-supplied identity.
  const control = (input: WorkerControl, actor?: string) =>
    Effect.map(
      Effect.all([Clock.Clock, randomUuidV4]),
      ([clock, revision]): WorkerControlResult => {
        const worker = entries.get(input.id);
        if (!worker) return { status: "unavailable", worker: null };
        if (worker.mode === "listener") return { status: "protected", worker };
        if (worker.mode === "process" && worker.running &&
            (worker.contactLost || clock.currentTimeMillisUnsafe() - (worker.lastContact ?? 0) > 45_000))
          return { status: "unavailable", worker: {...worker,contactLost:true} };
        const now = clock.currentTimeMillisUnsafe();
        const key = JSON.stringify([actor, input.id, input.revision, input.action]);
        for (const [id, entry] of decisions) if (entry.expires <= now) decisions.delete(id);
        if (actor !== undefined && input.review) {
          if (
            worker.revision !== input.revision ||
            !availableWorkerActions(worker, true).includes(input.action)
          )
            return { status: "stale", worker };
          if (decisions.size >= 512) return { status: "unavailable", worker };
          decisions.set(revision, { key, expires: now + 30000 });
          return { status: "preview", decision: revision, worker };
        }
        const fingerprint =
          actor !== undefined && input.decision
            ? createHash("sha256")
                .update(JSON.stringify([input.decision, key]))
                .digest("hex")
            : null;
        for (const [digest, expiry] of receipts) if (expiry <= now) receipts.delete(digest);
        // Return current truth, never roll the UI back to a superseded receipt.
        if (fingerprint && receipts.has(fingerprint)) {
          if (worker.mode === "process" || worker.paused !== (input.action === "pause"))
            return { status: "stale", worker };
          return { status: "applied", worker };
        }
        const pending = input.decision ? decisions.get(input.decision) : undefined;
        if (actor !== undefined && (!pending || pending.key !== key))
          return { status: "stale", worker };
        if (pending?.receipt)
          return pending.receipt.worker?.revision === worker.revision
            ? pending.receipt
            : { status: "stale", worker };
        const lastControl={action:input.action,at:now};
        const attempts:NonNullable<InternalWorker["attempts"]>=[
          {...lastControl,id:revision,result:worker.mode==="process"?"dispatched" as const:"applied" as const},
          ...(worker.attempts??[]),
        ].slice(0,12);
        const commit = (): WorkerControlResult => {
          if (worker.mode === "process") {
            if (worker.remoteActions && (!actor || !availableWorkerActions(worker,true).includes(input.action)))
              return {status:"protected",worker};
            const send = processes.get(worker.id);
            if (
              !send ||
              worker.revision !== input.revision ||
              worker.events[0]?.kind === "stopping"
            )
              return { status: "stale", worker };
            if (input.action !== "stop") {
              if (!worker.canSuspend) return { status: "protected", worker };
              if (worker.transition || worker.paused === (input.action === "pause"))
                return { status: "stale", worker };
              const next: InternalWorker = {
                ...worker,
                revision,
                lastControl,attempts,
                transition: input.action === "pause" ? "pausing" : "resuming",
              };
              entries.set(worker.id, next);
              rememberDispatch(next,now);
              send(input.action);
              return { status: "applied", worker: next };
            }
            const { transition: _pending, ...stoppable } = worker;
            const next = {
              ...stoppable,
              lastControl,attempts,
              revision,
              events: record(worker, "stopping", clock.currentTimeMillisUnsafe()),
            };
            entries.set(worker.id, next);
            rememberDispatch(next,now);
            send("stop");
            return { status: "applied", worker: next };
          }
          if (input.action === "stop") return { status: "protected", worker };
          const paused = input.action === "pause";
          if (input.revision !== worker.revision || paused === worker.paused)
            return { status: "stale", worker };
          if (root) {
            try {
              if (paused) {
                mkdirSync(root, { recursive: true, mode: 0o700 });
                mkdirSync(marker(worker.id), { mode: 0o700 });
              } else {
                rmdirSync(marker(worker.id));
              }
            } catch {
              return { status: "storage-error", worker };
            }
          }
          const next = {
            ...worker,
            paused,
            lastControl,attempts,
            revision,
            events: record(worker, paused ? "paused" : "resumed", clock.currentTimeMillisUnsafe()),
          };
          persist(attemptFile(worker.id),attempts);
          entries.set(input.id, next);
          return { status: "applied", worker: next };
        };
        const receipt = commit();
        if (pending) {
          if (fingerprint && receipt.status === "applied" && worker.mode !== "process") {
            receipts.set(fingerprint, now + 60000);
            while (receipts.size > 512) receipts.delete(receipts.keys().next().value!);
            persist("decisions.json", [...receipts]);
          }
          pending.receipt = receipt;
          pending.expires = now + 60000;
        }
        return receipt;
      },
    );

  const register = (id: string, name: string, mode: InternalWorker["mode"]) =>
    Effect.acquireRelease(
      Effect.map(Effect.all([Clock.Clock, randomUuidV4]), ([clock, revision]) => {
        if (entries.has(id)) throw new Error("Duplicate internal worker " + id);
        const paused = mode !== "listener" && restored(id);
        const prior=previousEvents(id);
        const policy=prior.find(event=>event.kind==="paused"||event.kind==="resumed");
        const at = clock.currentTimeMillisUnsafe();
        entries.set(id, {
          id,
          name,
          mode,
          decisionProtocol: 1,
          paused,
          running: false,
          ...(mode!=="listener"?{attempts:loadAttempts(id)}:{}),
          ...(policy&&mode!=="listener"?{lastControl:{action:policy.kind==="paused"?"pause" as const:"resume" as const,at:policy.at}}:{}),
          events: [{ kind: paused ? "restored" : "registered", at }, ...prior],
          revision,
          lastStart: null,
          lastFinish: null,
          outcome: "none",
        });
        let closed = false;
        return {
          close() {
            closed = true;
            entries.delete(id);
          },
          request<A, E, R, E2>(
            work: Effect.Effect<A, E, R>,
            denied: Effect.Effect<never, E2>,
          ): Effect.Effect<A, E | E2, R> {
            return Effect.suspend<A, E | E2, R>(() => {
              const current = entries.get(id);
              if (closed || mode !== "request" || !current || current.paused) return denied;
              const start = clock.currentTimeMillisUnsafe();
              entries.set(id, {
                ...current,
                active: (current.active ?? 0) + 1,
                running: true,
                lastStart: start,
                events: record(current, "started", start),
              });
              return work.pipe(
                Effect.onExit((exit) =>
                  Effect.sync(() => {
                    const latest = entries.get(id);
                    if (closed || !latest) return;
                    const end = clock.currentTimeMillisUnsafe();
                    const active = (latest.active ?? 1) - 1;
                    const outcome = Exit.isSuccess(exit)
                      ? "completed"
                      : Cause.hasInterruptsOnly(exit.cause)
                        ? "interrupted"
                        : "failed";
                    entries.set(id, {
                      ...latest,
                      active,
                      running: active > 0,
                      lastFinish: end,
                      outcome,
                      events: record(latest, outcome, end),
                    });
                  }),
                ),
              );
            });
          },
          wrap<A, E, R>(work: Effect.Effect<A, E, R>) {
            return Effect.suspend(() => {
              const current = entries.get(id);
              if (closed || !current || current.paused || current.running || (mode==="periodic" && deferWorker(id))) return Effect.void;
              entries.set(id, {
                ...current,
                running: true,
                lastStart: clock.currentTimeMillisUnsafe(),
              });
              return work.pipe(
                Effect.asVoid,
                Effect.onExit((exit) =>
                  Effect.sync(() => {
                    const latest = entries.get(id);
                    if (!closed && latest) {
                      const at = clock.currentTimeMillisUnsafe();
                      const outcome = Exit.isSuccess(exit)
                        ? "completed"
                        : Cause.hasInterruptsOnly(exit.cause)
                          ? "interrupted"
                          : "failed";
                      const change =
                        outcome === "failed" && latest.outcome !== "failed"
                          ? "failed"
                          : latest.mode === "listener" && outcome !== "failed"
                            ? "stopped"
                            : outcome === "completed" && latest.outcome === "failed"
                              ? "recovered"
                              : null;
                      entries.set(id, {
                        ...latest,
                        running: false,
                        lastFinish: at,
                        outcome,
                        events: change ? record(latest, change, at) : latest.events,
                      });
                    }
                  }),
                ),
              );
            });
          },
        };
      }),
      (entry) => Effect.sync(entry.close),
    );
  const current = list.pipe(Effect.map((rows) =>
    rows.filter((row) => row.running || !priorResults.has(row.id)),
  ));
  return { list, current, control, register, trackProcess };
}

// Small standalone layers in tests and command-line tools have no server to expose.
export class WorkerRegistry extends Context.Reference<ReturnType<typeof makeRegistry> | undefined>(
  "orbit/background/InternalWorkers",
  { defaultValue: () => undefined },
) {}

export const periodic = Effect.fn("InternalWorkers.periodic")(function* <A, E, R>(
  id: string,
  name: string,
  work: Effect.Effect<A, E, R>,
) {
  const registry = yield* WorkerRegistry;
  if (!registry) return Effect.asVoid(work);
  const entry = yield* registry.register(id, name, "periodic");
  return entry.wrap(work);
});

// Lossless subscriptions must stay attached. Expose lifecycle, never drop an event.
export const protectedWork = Effect.fn("InternalWorkers.protectedWork")(function* <A, E, R>(
  id: string,
  name: string,
  work: Effect.Effect<A, E, R>,
) {
  const registry = yield* WorkerRegistry;
  if (!registry) return Effect.asVoid(work);
  const entry = yield* registry.register(id, name, "listener");
  return entry.wrap(work);
});

export function listen<A, E, R>(id: string, name: string, work: Effect.Effect<A, E, R>) {
  return protectedWork(id, name, work).pipe(Effect.flatMap(forkParked));
}

// Retain the original fork semantics for services that start before activation.
export const monitor =
  (id: string, name: string) =>
  <A, E, R>(work: Effect.Effect<A, E, R>) =>
    protectedWork(id, name, work).pipe(Effect.flatMap((effect) => Effect.forkScoped(effect)));

// Session provisioning is optional. Pausing discovery must not prevent a
// provider session from starting without external plugins.
export const pluginOperation = Effect.fn("InternalWorkers.pluginOperation")(function* (
  id: string,
  name: string,
) {
  const registry = yield* WorkerRegistry;
  return registry ? yield* registry.register(id, name, "request") : undefined;
});
