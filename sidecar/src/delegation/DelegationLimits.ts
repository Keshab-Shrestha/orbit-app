import type { OrchestrationV2Subagent, RunId, ThreadId } from "@orbit/contracts";
import * as Effect from "effect/Effect";

import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

// ADR-124. One set of limits for every way an agent hands work to another agent: Orbit's `agent` tool
// (a Board task run) and the upstream `delegate_task` tool (a sub-agent thread). Fixed code decides; a
// model cannot raise them.

/** Hops from the owner's thread: owner -> 1 -> 2 -> 3. A thread at depth 3 cannot delegate again. */
export const MAX_DELEGATION_DEPTH = 3;
/** Unfinished sub-agents one run of a thread may hold at once. */
export const MAX_OPEN_CHILDREN_PER_RUN = 5;

type Threads = Pick<ThreadManagement.ThreadManagementService["Service"], "getThreadRecords">;

/** The thread that started `threadId`: its sub-agent parent, else the sender of its first message (a task run). */
const parentThreadOf = Effect.fn("delegation.parentThreadOf")(function* (threads: Threads, threadId: ThreadId) {
  const records = yield* threads.getThreadRecords(threadId, ["messages"]).pipe(Effect.orElseSucceed(() => null));
  if (records === null) return null;
  // Read defensively: a partial projection (an old record, a test fake) must not break a delegation.
  const lineageParent: ThreadId | null | undefined = records.thread?.lineage?.parentThreadId;
  if (lineageParent != null) return lineageParent;
  const messages: ReadonlyArray<{ readonly senderThreadId?: ThreadId | undefined }> = records.messages ?? [];
  return messages.find((m) => m.senderThreadId !== undefined)?.senderThreadId ?? null;
});

/** How many delegation hops lie above `threadId`, counted up to MAX_DELEGATION_DEPTH. A cycle stops the walk. */
export const delegationDepth = Effect.fn("delegation.depth")(function* (threads: Threads, threadId: ThreadId) {
  const visited = new Set<ThreadId>([threadId]);
  let current: ThreadId | null = threadId;
  let depth = 0;
  while (current !== null && depth < MAX_DELEGATION_DEPTH) {
    const parentId: ThreadId | null = yield* parentThreadOf(threads, current);
    if (parentId === null || visited.has(parentId)) break;
    visited.add(parentId);
    depth += 1;
    current = parentId;
  }
  return depth;
});

/** `threadId` and every thread above it in the delegation chain (at most MAX_DELEGATION_DEPTH hops). A cycle stops the walk. */
export const delegationChain = Effect.fn("delegation.chain")(function* (threads: Threads, threadId: ThreadId) {
  const chain = new Set<ThreadId>([threadId]);
  let current: ThreadId | null = threadId;
  for (let hop = 0; hop < MAX_DELEGATION_DEPTH && current !== null; hop += 1) {
    const parentId: ThreadId | null = yield* parentThreadOf(threads, current);
    if (parentId === null || chain.has(parentId)) break;
    chain.add(parentId);
    current = parentId;
  }
  return chain;
});

const ENDED: ReadonlySet<OrchestrationV2Subagent["status"]> = new Set(["completed", "failed", "cancelled", "interrupted"]);

/** Sub-agents that `runId` started (origin app_owned) and that have not ended. */
export const openChildren = (subagents: ReadonlyArray<OrchestrationV2Subagent>, runId: RunId) =>
  subagents.filter((s) => s.origin === "app_owned" && s.runId === runId && !ENDED.has(s.status)).length;

export const depthLimitMessage = `Delegation depth limit (${MAX_DELEGATION_DEPTH}) reached: this agent was itself delegated to, too many levels deep. Finish your part and report back to the thread that called you.`;
export const fanOutLimitMessage = `At most ${MAX_OPEN_CHILDREN_PER_RUN} delegated tasks can be open at once from one turn. Wait for one to finish (task_status), then delegate the next.`;
