import type { OrchestrationV2RunStatus } from "@orbit/contracts";

// ADR-178. The goal room: one feed of what the agents of a goal say. Pure rules, no hooks.
// It reads items that already exist in the chats of the goal. It stores nothing.

/** The part of a projected turn item that this file reads. Other item kinds are ignored. */
/** How far an agent is in its own list of steps. */
export interface RoomSteps {
  readonly done: number;
  readonly total: number;
  /** The step it does now. */
  readonly now: string | undefined;
}

export interface RoomItem {
  /** Set on a `todo_list` item. */
  readonly steps?: RoomSteps;
  readonly id: string;
  readonly type: string;
  readonly messageId?: string;
  readonly text?: string | undefined;
  readonly roomPost?: {
    readonly roomId: string;
    readonly postId: string;
    readonly text: string;
    readonly recipient?: { readonly threadId: string; readonly name: string } | undefined;
  } | undefined;
  readonly runStatus?: OrchestrationV2RunStatus | undefined;
  readonly runId?: string | null | undefined;
  readonly phase?: string | undefined;
  readonly streaming?: boolean | undefined;
  /** For a user message: the chat that sent it, when an agent sent it. */
  readonly senderThreadId?: string | undefined;
  readonly creationSource?: string | undefined;
  /** When the item changed last, in epoch milliseconds. */
  readonly at: number;
}

/** One chat of the goal: the manager or the run of one portion. */
export interface RoomSource {
  readonly threadId: string;
  readonly agentName: string;
  readonly isManager: boolean;
  readonly items: ReadonlyArray<RoomItem>;
}

export type RoomKind = "assigned" | "said" | "owner" | "decision" | "change";

export interface RoomRun {
  readonly threadId: string;
  readonly agentName: string;
  readonly status: OrchestrationV2RunStatus;
}

export interface RoomMessage {
  readonly key: string;
  readonly at: number;
  readonly kind: RoomKind;
  /** The agent that speaks. For "assigned", the agent that gave the work. */
  readonly from: string;
  readonly to: string;
  readonly senderThreadId: string | null;
  readonly receiverThreadId: string | null;
  readonly text: string;
  /** The chat to open for this message. */
  readonly threadId: string;
  readonly runs?: ReadonlyArray<RoomRun>;
}

export const ROOM_TEXT_LIMIT = 280;
export const ROOM_MESSAGE_LIMIT = 50;

const clip = (text: string): string => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > ROOM_TEXT_LIMIT ? `${one.slice(0, ROOM_TEXT_LIMIT - 1)}…` : one;
};

/** The full text of the team messages available in the participating chats, oldest first. */
export function goalConversation(sources: ReadonlyArray<RoomSource>): ReadonlyArray<RoomMessage> {
  const nameOf = new Map(sources.map((source) => [source.threadId, source.agentName]));
  const manager = sources.find((source) => source.isManager);
  const messages: RoomMessage[] = [];
  const posts = new Map<string, RoomMessage>();
  const runsByPost = new Map<string, RoomRun[]>();
  for (const source of sources) {
    const roomRuns = new Map(source.items.flatMap((item) =>
      item.roomPost && item.roomPost.roomId === manager?.threadId && item.runId
        ? [[item.runId, item.roomPost] as const] : [],
    ));
    for (const item of source.items) {
      const text = item.text ?? "";
      if (text.trim() === "") continue;
      const base = { key: `${source.threadId}:${item.id}`, at: item.at, text, threadId: source.threadId };
      if (item.type === "user_message" && item.roomPost && item.roomPost.roomId === manager?.threadId) {
        const { postId, text, recipient } = item.roomPost;
        const existing = posts.get(postId);
        if (!existing || base.at < existing.at) {
          posts.set(postId, {
            ...base, key: `room:${postId}`, text, from: "You", to: recipient?.name ?? "Everyone",
            kind: "owner", senderThreadId: null,
            receiverThreadId: recipient && nameOf.has(recipient.threadId) ? recipient.threadId : null,
          });
        }
        if (item.runStatus) {
          const runs = runsByPost.get(postId) ?? [];
          if (!runs.some((run) => run.threadId === source.threadId)) {
            runs.push({ threadId: source.threadId, agentName: source.agentName, status: item.runStatus });
            runsByPost.set(postId, runs);
          }
        }
        continue;
      }
      const inRoom = !!item.runId && roomRuns.has(item.runId);
      if (item.type === "assistant_message" && (item.streaming !== true || inRoom) && item.phase !== "commentary") {
        const receiver = source.isManager ? undefined : manager;
        messages.push({
          ...base,
          kind: "said",
          from: source.agentName,
          to: inRoom ? (roomRuns.get(item.runId!)?.recipient ? "You" : "Everyone") : source.isManager ? "Owner" : receiver?.agentName ?? "Manager",
          senderThreadId: source.threadId,
          receiverThreadId: inRoom ? null : receiver?.threadId ?? null,
        });
        continue;
      }
      if (item.type !== "user_message" || item.senderThreadId === undefined) continue;
      // Include direct tool messages to the manager. Automatic result wakes are represented by the worker's answer.
      if (source.isManager && item.creationSource !== "mcp") continue;
      const sender = nameOf.get(item.senderThreadId);
      if (sender === undefined) continue;
      messages.push({
        ...base,
        kind: "assigned",
        from: sender,
        to: source.agentName,
        senderThreadId: item.senderThreadId,
        receiverThreadId: source.threadId,
      });
    }
  }
  for (const [postId, post] of posts) {
    messages.push({ ...post, runs: runsByPost.get(postId) ?? [] });
  }
  return messages.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
}

/** A compact preview of the latest messages for the Room panel. */
export function goalRoomPreview(messages: ReadonlyArray<RoomMessage>): ReadonlyArray<RoomMessage> {
  return messages.slice(-ROOM_MESSAGE_LIMIT).map((message) => ({ ...message, text: clip(message.text) }));
}

// Merge by stable event identity. Keep review metadata out of message delivery,
// unread counts and conversation text. A request is not proof of approval.
export function replayTimeline(messages: readonly RoomMessage[], sources: readonly RoomSource[]) {
  const events = new Map(messages.map(message => [message.key, message]));
  for (const source of sources) {
    for (const item of source.items) {
      const decision = item.type === "approval_request" || item.type === "user_input_request";
      if (!decision && item.type !== "file_change" && item.type !== "checkpoint") continue;
      const key = JSON.stringify(["activity", source.threadId, item.type, item.id]);
      const text = item.type === "approval_request" ? "Approval requested" :
        item.type === "user_input_request" ? "Question asked" :
        item.type === "checkpoint" ? "Checkpoint recorded" : "File change recorded";
      events.set(key, {
        key, at: item.at, threadId: source.threadId, kind: decision ? "decision" : "change",
        senderThreadId: source.threadId, receiverThreadId: null, from: source.agentName,
        to: decision ? "You" : "Workspace", text,
      });
    }
  }
  return [...events.values()].sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
}
