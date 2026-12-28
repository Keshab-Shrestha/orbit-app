import * as Schema from "effect/Schema";
import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

// Stable identifiers only. No source paths, user content, exception messages or commands.
export const WorkerEvent = Schema.Struct({
  at: NonNegativeInt,
  kind: Schema.Literals([
    "registered",
    "paused",
    "resumed",
    "failed",
    "recovered",
    "stopped",
    "started",
    "completed",
    "interrupted",
    "restored",
    "stopping",
    "disconnected",
  ]),
});
export type WorkerEvent = typeof WorkerEvent.Type;
export const WorkerAttempt = Schema.Struct({
  id:TrimmedNonEmptyString,
  at:NonNegativeInt,
  action:Schema.Literals(["pause","resume","stop"]),
  result:Schema.Literals(["dispatched","applied","paused","resumed","stopped","unverified"]),
});
export const InternalWorker = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  revision: TrimmedNonEmptyString,
  mode: Schema.Literals(["periodic", "listener", "request", "process"]),
  decisionProtocol: Schema.optional(Schema.Literal(1)),
  teamCapacity: Schema.optional(Schema.Struct({
    coordinators: Schema.optional(Schema.Array(Schema.Struct({
      name: TrimmedNonEmptyString, used: NonNegativeInt, age:Schema.NullOr(NonNegativeInt),
    }))),
    fleet: Schema.optional(Schema.Literals(["ready","offline","enrolling","paused"])),
    local: Schema.optional(NonNegativeInt),
    used: NonNegativeInt, pending: NonNegativeInt, limit: NonNegativeInt, waiting: NonNegativeInt,
  })),
  // Shared across diagnostic clients. A dispatch is not an acknowledgement.
  attempts:Schema.optional(Schema.Array(WorkerAttempt)),
  lastControl: Schema.optional(Schema.Struct({
    action: Schema.Literals(["pause", "resume", "stop"]),
    at: NonNegativeInt,
  })),
  contactLost: Schema.optional(Schema.Boolean),
  // Aggregate only. No OS identifiers are exposed to remote clients.
  groupChildren: Schema.optional(NonNegativeInt),
  groupSampleAt: Schema.optional(NonNegativeInt),
  progressStale: Schema.optional(Schema.Boolean),
  lastContact: Schema.optional(NonNegativeInt),
  progress: Schema.optional(Schema.Struct({
    at: NonNegativeInt,
    value: Schema.Int.check(Schema.isBetween({minimum:0,maximum:102})),
  })),
  providerRole: Schema.optional(Schema.Literals(["starts","turn"])),
  remoteActions: Schema.optional(Schema.Array(Schema.Literals(["pause","resume","stop"]))),
  cooperative: Schema.optional(Schema.Boolean),
  canSuspend: Schema.optional(Schema.Boolean),
  transition: Schema.optional(Schema.Literals(["pausing", "resuming", "unverified"])),
  active: Schema.optional(NonNegativeInt),
  paused: Schema.Boolean,
  running: Schema.Boolean,
  events: Schema.Array(WorkerEvent),
  lastStart: Schema.NullOr(NonNegativeInt),
  lastFinish: Schema.NullOr(NonNegativeInt),
  outcome: Schema.Literals(["none", "completed", "failed", "interrupted"]),
});
export type InternalWorker = typeof InternalWorker.Type;

export const WorkerControl = Schema.Struct({
  review: Schema.optional(Schema.Boolean),
  decision: Schema.optional(TrimmedNonEmptyString),
  id: TrimmedNonEmptyString,
  revision: TrimmedNonEmptyString,
  action: Schema.Literals(["pause", "resume", "stop"]),
});
export type WorkerControl = typeof WorkerControl.Type;

export const WorkerControlResult = Schema.Struct({
  decision: Schema.optional(TrimmedNonEmptyString),
  status: Schema.Literals(["preview","applied", "stale", "protected", "unavailable", "storage-error"]),
  worker: Schema.NullOr(InternalWorker),
});
export type WorkerControlResult = typeof WorkerControlResult.Type;
