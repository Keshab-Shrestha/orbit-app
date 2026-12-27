// @effect-diagnostics nodeBuiltinImport:off -- Stable assignment identities use Node’s SHA-256 implementation.
import { createHash } from "node:crypto";
import type { ProjectId } from "@orbit/contracts";
import { randomUuidV4 } from "@orbit/provider-core/server/randomUuid";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { sendComputerCommand } from "../computer/ComputerClient.ts";
import { workspaceRootOf } from "../projectNotes/ProjectNotesEffect.ts";
import { TaskRunService } from "../taskRuns/TaskRunService.ts";
import { type AgentCommand, type AgentText, readCalledAgent } from "./AgentReply.ts";

// Serialize assignment through launch, so simultaneous requests see the preceding specialist's reservation.
// The agent continues running in the background after dispatch releases this permit.
const assignmentLaunchLock = Semaphore.makeUnsafe(1);
export const withAssignmentLaunchLock = assignmentLaunchLock.withPermit;

type TaskCommand = Extract<AgentCommand, { op: "task" }>;

// Replaying an identical request during the same turn reuses the Board task even when the first response was lost.
export const agentAssignmentKey = Effect.fn("agents.assignmentKey")(function* (
  threadId: string, runId: string | null, command: TaskCommand, requestId?: string,
) {
  const identity = requestId !== undefined ? ["request", requestId] :
    [runId ?? (yield* randomUuidV4), command.agent.trim(), command.title, command.detail ?? "", command.parent_task_id ?? ""];
  // @effect-diagnostics-next-line globalJsonInEffect:off -- The structured key covers one caller and assignment.
  return `assignment:${createHash("sha256").update(JSON.stringify([threadId, identity])).digest("hex")}`;
});

export const prepareAgentAssignment = Effect.fn("agents.prepareAssignment")(function* (input: {
  readonly command: TaskCommand;
  readonly assignmentKey: string;
  readonly projectId: ProjectId;
  readonly skipCopy?: boolean;
  readonly sendCommand?: typeof sendComputerCommand;
}) {
  const taskRuns = yield* TaskRunService;
  const active = yield* taskRuns.activeAgentIds().pipe(Effect.result);
  if (active._tag === "Failure") return { ok: false, text: active.failure.message } satisfies AgentText;
  const root = yield* workspaceRootOf(input.projectId);
  const outcome = yield* Effect.promise(() => (input.sendCommand ?? sendComputerCommand)({
    ...input.command,
    assignment_key: input.assignmentKey,
    active_agent_ids: input.skipCopy ? [] : active.success,
    ...(root === null ? {} : { project_root: root }),
  }));
  return readCalledAgent(outcome);
});
