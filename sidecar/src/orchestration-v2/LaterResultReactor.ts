import {
  CommandId,
  MessageId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
} from "@orbit/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { reportLabel } from "@orbit/provider-core/server/notification";

import { listen } from "../background/InternalWorkers.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

// ADR-181 (fix after the first live run). A manager is a delegated task of the CEO. The platform wakes the CEO once for that task, when the manager
// first finishes (often a split to approve). Later, a worker's result wakes the manager again. That second run has no delegated task of its own, so the
// CEO never heard that the work ended and could not run the delivery check. This reactor sends one more wake to the parent in that case.

export class LaterResultReactor extends Context.Service<
  LaterResultReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("orbit/orchestration-v2/LaterResultReactor") {}

/**
 * True when a finished run of a delegated child is a later result the parent has not been told about.
 * The run must start from the wake of a delegated task (a worker's result: its message carries `delegatedCompletion`), and the parent's own task must have
 * delivered its first completion already. A wake from the goal approval or from the owner has no `delegatedCompletion`, so it never counts.
 * While that first completion is still pending, the platform delivers it and this reactor stays out.
 */
export function isLaterResult(input: {
  readonly run: Pick<OrchestrationV2Run, "status" | "delegatedTaskId">;
  /** A worker result wakes the manager with a message that carries `delegatedCompletion`. */
  readonly startMessage: {
    readonly delegatedCompletion?: unknown;
    readonly id?: string;
    readonly createdBy?: string;
    readonly creationSource?: string;
  } | undefined;
  readonly task: Pick<OrchestrationV2Subagent, "origin" | "completionDelivery"> | undefined;
}): boolean {
  if (input.run.status !== "completed" || input.run.delegatedTaskId !== undefined) return false;
  const message = input.startMessage;
  const scheduledResult = message?.createdBy === "agent" && message.creationSource === "server"
    && (message.id?.startsWith("goal-final:") || message.id?.startsWith("goal-help:"));
  if (!scheduledResult && message?.delegatedCompletion == null) return false;
  const state = input.task?.completionDelivery?.state;
  return input.task?.origin === "app_owned" && (state === "delivered" || state === "acknowledged");
}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  const handle: LaterResultReactor["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      if (event.type !== "run.updated" || event.payload.status !== "completed") return;
      const child = yield* projections.getThread(event.threadId);
      const parentThreadId = child.lineage.parentThreadId;
      const run = event.payload;
      // Most finished runs have no delegation lineage or goal wake.
      const possibleScheduledResult = run.userMessageId?.startsWith("goal-final:") || run.userMessageId?.startsWith("goal-help:");
      const delegatedChild = child.lineage.relationshipToParent === "subagent" && parentThreadId !== null;
      if (!delegatedChild && !possibleScheduledResult) return;
      const { messages } = yield* projections.getThreadRecords(child.id, ["messages"], { messageIds: [run.userMessageId] });
      const startMessage = messages.find((message) => message.id === run.userMessageId);
      const starter = startMessage?.senderThreadId;
      if (possibleScheduledResult && startMessage?.createdBy === "agent" && startMessage.creationSource === "server" &&
          starter && starter !== child.id && (!delegatedChild || starter !== parentThreadId)) {
        const { thread: destination } = yield* projections.getThreadRecords(starter, []);
        if (destination.archivedAt || destination.deletedAt || destination.projectId !== child.projectId) return;
        const key = `${child.id}:${run.id}`;
        const help = startMessage.id.startsWith("goal-help:");
        yield* engine.dispatch({
          type: "message.dispatch", threadId: starter, commandId: CommandId.make(`server:later-result:${key}`),
          messageId: MessageId.make(`message:later-result:${key}`), senderThreadId: child.id,
          text: `The project manager ${help ? "needs the owner's help" : "has finished the objective"}. Read the manager's answer in chat ${child.id}, run ${run.id}, and share it with the owner.`,
          attachments: [], dispatchMode: { type: "queue_after_active" }, createdBy: "agent", creationSource: "server",
        });
        return;
      }
      if (!delegatedChild) return;
      const parent = yield* projections.getThreadRecords(parentThreadId, ["subagents"]);
      if (parent.thread.archivedAt !== null || parent.thread.deletedAt !== null) return;
      const taskId = child.forkedFrom?.type === "node" ? child.forkedFrom.nodeId : undefined;
      const task = parent.subagents.find((candidate) => candidate.id === taskId && candidate.childThreadId === child.id);
      if (!isLaterResult({ run, startMessage, task }) || task === undefined) return;
      const label = reportLabel(task.title?.trim() || task.prompt);
      const key = `${child.id}:${run.id}`;
      yield* engine.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:later-result:${key}`),
        threadId: parentThreadId,
        messageId: MessageId.make(`message:later-result:${key}`),
        text: `Delegated task ${task.id} finished more work after its first report. Read its newest result with orbit_thread_read, threadId ${child.id}, before you answer the owner.`,
        notification: {
          source: { kind: "delegated_task", taskIds: [task.id], childThreadId: child.id },
          outcome: "completed",
          summary: `Delegated task${label === undefined ? "" : ` "${label}"`} has a later result`,
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) => Effect.logWarning("waking the parent for a later result failed", { threadId: event.threadId, cause })),
      ),
  );

  const start: LaterResultReactor["Service"]["start"] = () =>
    listen("later-results", "Deferred results",
      Stream.runForEach(engine.streamDomainEvents, handle).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => Effect.logWarning("later result event stream failed", { cause }),
        ),
        Effect.andThen(Effect.sleep("1 second")),
        Effect.forever,
      ),
    );

  return { start, handle } satisfies LaterResultReactor["Service"];
});

export const layer = Layer.effect(LaterResultReactor, make);
