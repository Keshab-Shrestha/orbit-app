import * as Schema from "effect/Schema";

import { IsoDateTime, MessageId, ProjectId, RunId, TaskRunId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { OrchestrationV2ThreadLaunchWorkspaceStrategy } from "./orchestrationV2.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

import { ProviderInstanceId } from "./providerInstance.ts";

const TaskRoutingRule = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  kind: Schema.Literals(["all", "deep", "quick", "writing", "research"]),
  economy: Schema.Boolean,
});
export const TaskRoutingPolicy = Schema.Struct({
  selective: Schema.Boolean,
  automatic: Schema.Boolean,
  crossProvider: Schema.Boolean,
  models: Schema.Array(TaskRoutingRule),
});
export type TaskRoutingPolicy = typeof TaskRoutingPolicy.Type;

export const TaskRunSkillContext = Schema.Struct({
  requiredChecks: Schema.optional(Schema.Array(Schema.String)),
  execution: Schema.optional(Schema.Struct({ runtimeMode: RuntimeMode, interactionMode: ProviderInteractionMode })),
  title: Schema.String,
  soulVersion: Schema.optional(Schema.Int),
  providerVersion: Schema.optional(Schema.String),
  included: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, revision: Schema.optional(Schema.String), characters: Schema.optional(Schema.Int) })),
  omitted: Schema.Number,
  inactive: Schema.optional(Schema.Number),
  route: Schema.optional(Schema.Struct({
    model: Schema.String,
    instance: Schema.String,
    reason: Schema.String,
    version: Schema.optional(Schema.String),
    category: Schema.optional(Schema.String),
    experiment: Schema.optional(Schema.String),
  })),
});
export type TaskRunSkillContext = typeof TaskRunSkillContext.Type;

export const TaskRunPublication = Schema.Struct({
  status: Schema.Literals(["committed", "pushed", "push_failed"]),
  commit: Schema.String,
  destination: Schema.String,
});
export type TaskRunPublication = typeof TaskRunPublication.Type;

export const TaskRunHistoryDetails = Schema.Struct({
  title: Schema.NullOr(Schema.String),
  checkout: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  runtimeId: Schema.NullOr(RunId),
  runtimeIds: Schema.Array(RunId),
  status: Schema.NullOr(Schema.String),
  completedAt: Schema.NullOr(IsoDateTime),
  available: Schema.Boolean,
  publication: Schema.optional(TaskRunPublication),
});

/**
 * ADR-077: one run of a Board task by an agent. The run is a chat thread. The sidecar keeps the link and the skill snapshot.
 * The state of the run comes from its chat thread.
 */
export const TaskRun = Schema.Struct({
  id: TaskRunId,
  /** The id of the Board task (kept by the Orbit store, not by the sidecar). */
  taskId: TrimmedNonEmptyString,
  agentId: Schema.NullOr(TrimmedNonEmptyString),
  threadId: ThreadId,
  projectId: ProjectId,
  startedAt: IsoDateTime,
  originThreadId: Schema.optional(ThreadId),
  originMessageId: Schema.optional(MessageId),
  routing: Schema.optional(Schema.Struct({
    name: Schema.String,
    department: Schema.optional(Schema.String),
    busyCopy: Schema.Boolean,
    reason: Schema.optional(Schema.String),
  })),
  revisesRunId: Schema.optional(TaskRunId),
  recovered: Schema.optional(Schema.Boolean),
  inbox: Schema.optional(Schema.Struct({
    runtimeId: RunId,
    kind: Schema.Literals(["verified", "review", "recovering", "failed"]),
    reason: Schema.String,
  })),
  /** The Orbit skill text that was included at launch. Absent for older runs or when resolution failed. */
  skillContext: Schema.optional(TaskRunSkillContext),
  history: Schema.optional(TaskRunHistoryDetails),
});
export type TaskRun = typeof TaskRun.Type;

export const StartTaskRunInput = Schema.Struct({
  taskId: TrimmedNonEmptyString,
  agentId: Schema.NullOr(TrimmedNonEmptyString),
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  /** The first message of the thread: the soul of the agent and the text of the task. */
  prompt: TrimmedNonEmptyString,
  taskBrief: Schema.optional(Schema.String),
  taskKind: Schema.optional(Schema.Literals(["quick","deep","research","writing"])),
  /** The project default is used when this is absent. */
  modelSelection: Schema.optional(ModelSelection),
  /** The rights of the run. Absent means the default of a new chat. A chat agent that calls an agent (ADR-082) passes its own, so the called agent gets no more than the caller. */
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
  /** The calling chat thread when an agent starts this run over MCP (ADR-082). */
  callerThreadId: Schema.optional(ThreadId),
  /** Workspace isolation strategy. Defaults to `{ type: "root" }` when omitted. */
  workspaceStrategy: Schema.optional(OrchestrationV2ThreadLaunchWorkspaceStrategy),
  /** A first launch from Chat is pinned to the project root and checkout the user saw. */
  chatLaunch: Schema.optional(Schema.Struct({
    projectRoot: TrimmedNonEmptyString,
    sourceThreadId: Schema.optional(ThreadId),
    branch: Schema.NullOr(TrimmedNonEmptyString),
  })),
  /**
   * The run is by an agent that never edits files (kit `research` or `think`). Such a run does not count for the one-run-per-folder
   * rule (ADR-111), so steps of a workflow that run together (ADR-114) can share the project folder. Only the workflow runner sets it.
   */
  readOnly: Schema.optional(Schema.Boolean),
});
export type StartTaskRunInput = typeof StartTaskRunInput.Type;

export const StartTaskRunResult = Schema.Struct({ run: TaskRun });
export type StartTaskRunResult = typeof StartTaskRunResult.Type;

export const RequestTaskRunChangesInput = Schema.Struct({
  runId: TaskRunId,
  requestId: MessageId,
  checkout: TrimmedNonEmptyString,
  branch: Schema.NullOr(TrimmedNonEmptyString),
  taskTitle: TrimmedNonEmptyString,
  feedback: TrimmedNonEmptyString.check(Schema.isMaxLength(8_000)),
  /** Recover the named terminal turn instead of submitting review feedback. */
  recoverFromRunId: Schema.optional(RunId),
  verifiedActionsForRunId: Schema.optional(RunId),
  /** Owner-confirmed follow-up in a blocked assignment. Never dispatch another turn. */
  returnResultRunId: Schema.optional(RunId),
});
export type RequestTaskRunChangesInput = typeof RequestTaskRunChangesInput.Type;

export const ListTaskRunsInput = Schema.Struct({
  latestByTaskAndThread: Schema.optional(Schema.Boolean),
  taskId: Schema.optional(TrimmedNonEmptyString),
  history: Schema.optional(Schema.Struct({
    limit: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(50)),
    before: Schema.optional(TaskRunId),
    runId: Schema.optional(TaskRunId),
  })),
});
export type ListTaskRunsInput = typeof ListTaskRunsInput.Type;

/** Newest first. */
export const ListTaskRunsResult = Schema.Struct({
  runs: Schema.Array(TaskRun),
  more: Schema.optional(Schema.Boolean),
});
export type ListTaskRunsResult = typeof ListTaskRunsResult.Type;

export const TaskRunPublishInput = Schema.Struct({
  runId: TaskRunId,
  confirmation: Schema.optional(Schema.Struct({
    token: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    message: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  })),
});
export const TaskRunPublishResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("preview"),
    token: Schema.String,
    checkout: Schema.String,
    branch: Schema.String,
    destination: Schema.String,
    diff: Schema.String,
    commit: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    status: Schema.Literals(["pushed", "push_failed"]),
    commit: Schema.String,
    destination: Schema.String,
    detail: Schema.optional(Schema.String),
  }),
]);
export type TaskRunPublishInput = typeof TaskRunPublishInput.Type;
export type TaskRunPublishResult = typeof TaskRunPublishResult.Type;

export const TaskRunErrorReason = Schema.Literals([
  "active_run",
  "concurrency_limit",
  "workspace_busy",
  "permission_denied",
  "no_model",
  "project_not_found",
  "failed",
]);
export type TaskRunErrorReason = typeof TaskRunErrorReason.Type;

export class TaskRunError extends Schema.TaggedError<TaskRunError>()("TaskRunError", {
  reason: TaskRunErrorReason,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
