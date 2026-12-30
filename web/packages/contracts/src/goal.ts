import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * A manager splits a Board goal into assignments. The service schedules new splits automatically.
 * Legacy splits awaiting approval remain available through the original approval flow.
 */
export const GoalStatus = Schema.Literals(["planning", "proposed", "approved", "stopped"]);
export type GoalStatus = typeof GoalStatus.Type;

/** One part of the split. `startedTaskId` is the Board task of the run that used up this portion, or null while it is unused. */
const ManagedModel = Schema.Struct({instanceId:TrimmedNonEmptyString,model:TrimmedNonEmptyString});
export const ProjectLimits = Schema.Struct({
  deadline: Schema.Int, tokens: Schema.Int, dollars: Schema.Number, perMillion: Schema.Number,
  parallel: Schema.Int, write: Schema.Boolean, rebalance: Schema.Boolean,
  models: Schema.Array(ManagedModel).check(Schema.isMaxLength(2)),
});
export type ProjectLimits = typeof ProjectLimits.Type;
export const ProjectSupervision = Schema.Struct({
  project: ProjectId, root: Schema.String, stamp: Schema.String, objective: Schema.String,
  stage: Schema.Literals(["proposal","pilot","expanded"]),
  paused: Schema.Boolean, limits: ProjectLimits, approvedAt: Schema.optional(Schema.Int),
  agents: Schema.Array(Schema.Struct({id:Schema.String,key:Schema.String,skills:Schema.Array(Schema.String)})),
  events: Schema.Array(Schema.Struct({at:Schema.Int,text:Schema.String})),
});
export type ProjectSupervision = typeof ProjectSupervision.Type;
export const GoalPortion = Schema.Struct({
  supervision: Schema.optional(ProjectSupervision),
  agentId: TrimmedNonEmptyString,
  agentName: Schema.String,
  consultation: Schema.optional(Schema.Literals(["advice", "design"])),
  correctionOwner: Schema.optional(Schema.Int),
  routingReason: Schema.optional(Schema.String),
  automaticAgent: Schema.optional(Schema.Boolean),
  outputs: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  criteria: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  execution: Schema.optional(Schema.Struct({
    audit: Schema.optional(Schema.Boolean),
    assessment: Schema.optional(Schema.Struct({
      state: Schema.Literals(["pending","advice","pass","changes","disputed","blocked"]),
      packet: Schema.String,
      sources: Schema.Array(Schema.String),
      findings: Schema.Array(Schema.String),
      previous: Schema.optional(Schema.Array(Schema.String)),
    })),
    provider: Schema.optional(Schema.String),
    reservedTokens: Schema.optional(Schema.Int),
    tokenGap: Schema.optional(Schema.Boolean),
    workspace: Schema.optional(Schema.String),
    pendingFiles: Schema.optional(Schema.Array(Schema.String)),
    acceptedChanges: Schema.optional(Schema.Array(Schema.String)),
    baseline: Schema.optional(Schema.Array(Schema.String)),
    fingerprints: Schema.optional(Schema.Array(Schema.String)),
    checkpoint: Schema.optional(Schema.String),
    checkedCriteria: Schema.optional(Schema.Int),
    lesson: Schema.optional(Schema.String),
    started: Schema.optional(Schema.String),
    finished: Schema.optional(Schema.String),
    evidence: Schema.optional(Schema.Literals(["reported","checked","reviewed","failed"])),
    files: Schema.optional(Schema.Array(Schema.String)),
    missing: Schema.optional(Schema.Array(Schema.String)),
    tokens: Schema.optional(Schema.Int),
    model: Schema.optional(Schema.String),
    resumed: Schema.optional(Schema.Boolean),
    correction: Schema.optional(Schema.String),
    decision: Schema.optional(Schema.String),
    lastActivity: Schema.optional(Schema.String),
    rechecked: Schema.optional(Schema.String),
    outputWorkspace: Schema.optional(Schema.String),
    sources: Schema.optional(Schema.Array(Schema.Struct({
      output: Schema.String,
      inputs: Schema.Array(Schema.Struct({ path:Schema.String, digest:Schema.String, via:Schema.String, inferred:Schema.Boolean })),
      partial: Schema.Boolean,
      folder: Schema.optional(Schema.String),
    }))),
    staleInputs: Schema.optional(Schema.Array(Schema.String)),
    invalidated: Schema.optional(Schema.Array(Schema.String)),
    paused: Schema.optional(Schema.Boolean),
  })),
  title: TrimmedNonEmptyString,
  instructions: Schema.String,
  startedTaskId: Schema.NullOr(Schema.String),
  approved: Schema.optional(Schema.Boolean),
  /** Absent on splits made before automatic dispatch. Stable across restarts. */
  assignmentId: Schema.optional(TrimmedNonEmptyString),
  sourceAgentId: Schema.optional(TrimmedNonEmptyString),
  previousAssignments: Schema.optional(Schema.Array(Schema.Struct({
    assignmentId: TrimmedNonEmptyString,
    agentId: TrimmedNonEmptyString,
    agentName: Schema.String,
    startedTaskId: Schema.NullOr(Schema.String),
    reason: Schema.String,
  }))),
  /** Zero-based indices within this immutable split. */
  dependsOn: Schema.optional(Schema.Array(Schema.Int)),
  reviewRole: Schema.optional(Schema.Literals(["review","after-review"])),
  dispatchState: Schema.optional(Schema.Literals(["waiting", "queued", "running", "completed", "needs_attention"])),
  checkAfter: Schema.optional(IsoDateTime),
  queueReason: Schema.optional(Schema.Literals(["concurrency_limit", "workspace_busy"])),
  dispatchError: Schema.optional(Schema.String),
  /** ADR-186. How the plan says this part will be proved. The owner sees it before approval. */
  proof: Schema.optional(Schema.Struct({
    kind: Schema.Literals(["pictures", "check", "file", "answer"]),
    how: TrimmedNonEmptyString,
  })),
  /** What Orbit found itself after the part ended. Absent when code cannot check the proof. */
  proved: Schema.optional(Schema.Struct({
    state: Schema.Literals(["shown", "missing"]),
    note: Schema.String,
    checks: Schema.optional(Schema.Array(Schema.String)),
    files: Schema.optional(Schema.Array(Schema.String)),
    pictures: Schema.optional(Schema.Array(Schema.Struct({
      path: Schema.String, thread: ThreadId, url: Schema.String, at: Schema.Number,
      when: Schema.Literals(["before", "during", "after", "now"]),
    }))),
  })),
  result: Schema.optional(Schema.String),
  lastRunId: Schema.optional(Schema.String),
  notified: Schema.optional(Schema.Boolean),
});
export type GoalPortion = typeof GoalPortion.Type;

export const Goal = Schema.Struct({
  /** The id of the Board task of the goal (the task of the manager's run). */
  goalTaskId: TrimmedNonEmptyString,
  managerAgentId: TrimmedNonEmptyString,
  managerThreadId: ThreadId,
  /** Chat that sent the current objective. Old goals may not have this link. */
  starterThreadId: Schema.optional(ThreadId),
  status: GoalStatus,
  portions: Schema.Array(GoalPortion),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Goal = typeof Goal.Type;

export const ListGoalsInput = Schema.Struct({
  forecast: Schema.optional(Schema.Struct({goalTaskId:TrimmedNonEmptyString,revision:IsoDateTime})),
  inspectAssignment: Schema.optional(Schema.Struct({
    goalTaskId: TrimmedNonEmptyString,
    assignmentId: TrimmedNonEmptyString,
    revision: IsoDateTime,
  })),
});
export type ListGoalsInput = typeof ListGoalsInput.Type;
export const ListGoalsResult = Schema.Struct({ goals: Schema.Array(Goal), forecast: Schema.optional(Schema.Struct({summary:Schema.String,details:Schema.Array(Schema.String)})), inspection: Schema.optional(Schema.String) });
export type ListGoalsResult = typeof ListGoalsResult.Type;

export const ApproveGoalInput = Schema.Struct({
  goalTaskId: TrimmedNonEmptyString,
  portion: Schema.optional(Schema.Struct({
    index: Schema.Int,
    revision: IsoDateTime,
    /** An explicit owner choice after an automatic assignment needs attention. */
    acceptWorkspace: Schema.optional(Schema.Boolean),
    verifyOutputs: Schema.optional(Schema.Boolean),
    control: Schema.optional(Schema.Struct({
      action: Schema.Literals(["pilot","expand","pause","resume","limits"]),
      limits: Schema.optional(ProjectLimits)
    })),
    replacementAgentId: Schema.optional(TrimmedNonEmptyString),
  })),
});
export type ApproveGoalInput = typeof ApproveGoalInput.Type;
export const ApproveGoalResult = Schema.Struct({ goal: Goal });
export type ApproveGoalResult = typeof ApproveGoalResult.Type;

export const RejectGoalInput = Schema.Struct({
  goalTaskId: TrimmedNonEmptyString,
  reason: Schema.optional(Schema.String),
});
export type RejectGoalInput = typeof RejectGoalInput.Type;
export const RejectGoalResult = Schema.Struct({ goal: Goal });
export type RejectGoalResult = typeof RejectGoalResult.Type;

export const StopGoalInput = Schema.Struct({ goalTaskId: TrimmedNonEmptyString });
export type StopGoalInput = typeof StopGoalInput.Type;
/** `failedThreads` lists the threads that could not be stopped. The goal is `stopped` in any case. */
export const StopGoalResult = Schema.Struct({ goal: Goal, failedThreads: Schema.Array(ThreadId) });
export type StopGoalResult = typeof StopGoalResult.Type;

/**
 * ADR-181 (S7b). The notes of a project: the file `.orbit/PROJECT.md` in the project folder. The window reads it to show the notes in the side panel.
 * The call only reads. It never fails for a missing or an unsafe file: `problem` says why there is no text.
 */
export const ReadProjectNotesInput = Schema.Struct({ projectId: ProjectId });
export type ReadProjectNotesInput = typeof ReadProjectNotesInput.Type;
export const ReadProjectNotesProblem = Schema.Literals(["no_folder", "unsafe_path", "unreadable"]);
export type ReadProjectNotesProblem = typeof ReadProjectNotesProblem.Type;
export const NOTES_DIRECTORY = ".orbit";
export const NOTES_FILE = "PROJECT.md";
export const NOTES_RELATIVE_PATH = `${NOTES_DIRECTORY}/${NOTES_FILE}`;
export const NOTES_MAX_BYTES = 20 * 1024;
export const NOTES_ENTRY_MAX_BYTES = 4 * 1024;

export const ReadProjectNotesResult = Schema.Struct({
  /** False when the project has no notes file, or no folder that can hold one. */
  exists: Schema.Boolean,
  text: Schema.String,
  /** The file is longer than the limit. Only the first part is in `text`. */
  truncated: Schema.Boolean,
  /** Why there is no text, or null when the file was read or does not exist. */
  problem: Schema.NullOr(ReadProjectNotesProblem),
});
export type ReadProjectNotesResult = typeof ReadProjectNotesResult.Type;

export const GoalErrorReason = Schema.Literals(["not_found", "bad_state", "wake_failed", "failed"]);
export type GoalErrorReason = typeof GoalErrorReason.Type;

export class GoalError extends Schema.TaggedError<GoalError>()("GoalError", {
  reason: GoalErrorReason,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
