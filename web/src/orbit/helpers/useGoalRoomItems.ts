import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@orbit/client-runtime/environment";
import type { EnvironmentId, OrchestrationV2ProjectedTurnItem, ThreadId } from "@orbit/contracts";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import { useMemo } from "react";

import { environmentThreadDetails } from "../../state/threads";
import type { RoomItem } from "./goalRoomModel";

// ADR-178. The items of several chats of a goal, read together. One atom reads every chat, so the count of chats can change.

const NONE: ReadonlyArray<ReadonlyArray<RoomItem>> = [];
const EMPTY_ATOM = Atom.make(NONE);

function toRoomItem(entry: OrchestrationV2ProjectedTurnItem): RoomItem | null {
  if (entry.visibility !== "local") return null;
  const item = entry.item;
  const at = DateTime.toEpochMillis(item.updatedAt);
  // Use structured records only. Never include prompts, paths, diffs or replies
  // in the metadata stream, even if the request is no longer pending.
  if (
    item.type === "approval_request" ||
    item.type === "user_input_request" ||
    item.type === "file_change" ||
    item.type === "checkpoint"
  ) {
    return { id: item.id, type: item.type, at };
  }
  if (item.type === "todo_list") {
    const done = item.steps.filter((step) => step.status === "completed").length;
    return { id: item.id, type: item.type, runId: item.runId, at, steps: { done, total: item.steps.length, now: item.steps.find((step) => step.status === "running")?.text } };
  }
  if (item.type === "assistant_message") {
    return {
      id: item.id,
      type: item.type,
      text: item.text,
      runId: item.runId,
      phase: item.phase,
      streaming: item.streaming,
      at,
    };
  }
  if (item.type === "user_message") {
    return {
      id: item.id,
      type: item.type,
      messageId: item.messageId,
      text: item.text,
      runId: item.runId,
      roomPost: item.context?.roomPost,
      senderThreadId: item.senderThreadId ?? item.linkedSender?.threadId,
      creationSource: item.creationSource,
      at,
    };
  }
  return null;
}

/** The room items of each chat, in the order of `threadIds`. Updates when any chat changes. */
export function useGoalRoomItems(
  environmentId: EnvironmentId,
  threadIds: ReadonlyArray<ThreadId>,
): ReadonlyArray<ReadonlyArray<RoomItem>> {
  const key = JSON.stringify(threadIds);
  const atom = useMemo(() => {
    const ids = JSON.parse(key) as ThreadId[];
    if (!ids.length) return null;
    const rooms = ids.map((threadId) =>
      Atom.make((get) => {
        const ref = scopeThreadRef(environmentId, threadId);
        const visible = get(environmentThreadDetails.visibleTurnItemsAtom(ref))
          .map(toRoomItem)
          .filter((item): item is RoomItem => item !== null);
        const projection = get(environmentThreadDetails.quietThreadAtom(ref))?.projection;
        if (!projection) return visible;
        const latestRun = new Map(projection.runs.map((run) => [run.userMessageId, run]));
        const receipts = projection.messages.flatMap((message): RoomItem[] => {
          const post = message.context?.roomPost;
          if (message.role !== "user" || !post) return [];
          const run = latestRun.get(message.id);
          return [
            {
              id: message.id,
              type: "user_message",
              text: message.text,
              runId: run?.id ?? message.runId,
              roomPost: post,
              runStatus: run?.status,
              at: DateTime.toEpochMillis(message.createdAt),
            },
          ];
        });
        return [...receipts, ...visible];
      }),
    );
    return Atom.make((get) => rooms.map((room) => get(room)));
  }, [environmentId, key]);
  const value = useAtomValue(atom ?? EMPTY_ATOM);
  return atom === null ? NONE : value;
}
