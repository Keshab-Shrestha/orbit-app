import type { OrchestrationV2ConversationMessage, OrchestrationV2Run } from "@orbit/contracts";
import { isOwnerTypedMessage } from "../decision/delegationTriage.ts";

type OriginRun = Pick<OrchestrationV2Run,
  "threadId" | "restartContinuationOfRunId" | "usageLimitContinuationOfRunId" |
  "delegatedTaskId" | "delegatedCompletion" | "sourcePlanRef" | "contextHandoffId">;

export function directShortcutRequest(
  run: OriginRun, message: Parameters<typeof isOwnerTypedMessage>[0] & Pick<OrchestrationV2ConversationMessage, "workflowScript">,
) {
  return !run.threadId.startsWith("quick-")
    && !run.restartContinuationOfRunId && !run.usageLimitContinuationOfRunId
    && !run.delegatedTaskId && !run.delegatedCompletion && !run.sourcePlanRef && !run.contextHandoffId
    && message.creationSource === "web" && !message.workflowScript && isOwnerTypedMessage(message);
}
