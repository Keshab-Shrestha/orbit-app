import { scopeThreadRef } from "@orbit/client-runtime/environment";
import { squashAtomCommandFailure } from "@orbit/client-runtime/state/runtime";
import { CommandId, type EnvironmentId, type MessageId, type ThreadId } from "@orbit/contracts";
import { useEffect, useState, type RefObject } from "react";
import { useVoiceActions, useVoiceTarget } from "../../orbit/voice/voiceActions";
import {useConfirmedAction} from "../../orbit/voice/useConfirmedShortcut";
import { VoiceConfirmation } from "../../orbit/voice/confirmation";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { resolveStorage } from "../../lib/storage";
import { newMessageId, randomUUID } from "../../lib/utils";
import type { RoomMessage } from "../../orbit/helpers/goalRoomModel";
import { readThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";

interface Member {
  readonly threadId: ThreadId;
  readonly agentName: string;
}

interface Delivery {
  readonly member: Member;
  readonly messageId: MessageId;
  readonly commandId: CommandId;
  readonly error?: string;
}

interface PendingPost {
  readonly postId: string;
  readonly text: string;
  readonly prompt: string;
  readonly recipient: Member | null;
  readonly deliveries: readonly Delivery[];
}

interface RoomDraft {
  readonly text: string;
  readonly recipientId: ThreadId | "";
  readonly pending: PendingPost | null;
}

const emptyDraft: RoomDraft = { text: "", recipientId: "", pending: null };
type RoomDrafts = Record<string, RoomDraft>;

// Save retry IDs before dispatch in case a reload happens between acceptance and the response.
const useRoomDrafts = create<{ byRoom: RoomDrafts }>()(persist(
  () => ({ byRoom: {} }),
  {
    name: "orbit:room-drafts:v1",
    storage: createJSONStorage(() =>
      resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
    ),
  },
));
const useSending = create(() => ({}) as Record<string, boolean>);

function updateDraft(key: string, patch: Partial<RoomDraft>) {
  useRoomDrafts.setState(({ byRoom }) => {
    const next = { ...byRoom };
    const draft = { ...(byRoom[key] ?? emptyDraft), ...patch };
    if (draft.text || draft.recipientId || draft.pending) next[key] = draft;
    else delete next[key];
    return { byRoom: next };
  });
}

export function useRoomComposer({ environmentId, roomId, members, messages, directRecipient }: {
  environmentId: EnvironmentId;
  roomId: ThreadId;
  members: readonly Member[];
  directRecipient?: Member | undefined;
  messages: readonly RoomMessage[];
}) {
  const start = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const key = JSON.stringify(directRecipient ? [environmentId, roomId, directRecipient.threadId] : [environmentId, roomId]);
  const draft = useRoomDrafts((state) => state.byRoom[key] ?? emptyDraft);
  const busy = useSending((state) => state[key] === true);

  async function deliver(post: PendingPost, deliveries: readonly Delivery[]) {
    if (!deliveries.length || useSending.getState()[key]) return;
    useSending.setState((current) => ({ ...current, [key]: true }));
    await (async () => {
      updateDraft(key, { pending: post });
      await Promise.all(deliveries.map(async (delivery) => {
        const { member, commandId, messageId } = delivery;
        let failure: Delivery | null = null;
        await (async () => {
          const shell = readThreadShell(scopeThreadRef(environmentId, member.threadId));
          if (!shell) throw new Error("Chat is unavailable.");
          const result = await start({
            environmentId,
            input: {
              threadId: member.threadId,
              commandId,
              runtimeMode: shell.runtimeMode,
              interactionMode: shell.interactionMode,
              dispatchMode: "queue",
              message: {
                messageId,
                role: "user",
                text: post.prompt,
                attachments: [],
                context: {
                  version: 1,
                  records: [],
                  roomPost: {
                    roomId,
                    postId: post.postId,
                    text: post.text,
                    ...(post.recipient && {
                      recipient: { threadId: post.recipient.threadId, name: post.recipient.agentName },
                    }),
                  },
                },
              },
            },
          });
          if (result._tag === "Failure") throw squashAtomCommandFailure(result);
        })().catch((error: unknown) => {
          failure = { ...delivery, error: error instanceof Error ? error.message : "Send failed." };
        });
        const remaining = useRoomDrafts.getState().byRoom[key]?.pending?.deliveries ?? [];
        const next = remaining.flatMap((candidate) =>
          candidate.messageId === messageId ? (failure ? [failure] : []) : [candidate],
        );
        updateDraft(key, next.length ? { pending: { ...post, deliveries: next } } : emptyDraft);
      }));
    })().finally(() => {
      useSending.setState((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      }, true);
    });
  }

  async function send() {
    const text = draft.text.trim();
    if (!text || draft.pending || useSending.getState()[key] || useRoomDrafts.getState().byRoom[key] !== draft) return false;
    const recipient = directRecipient ?? members.find((member) => member.threadId === draft.recipientId) ?? null;
    if (draft.recipientId && !recipient) return;
    const recipients = recipient ? [recipient] : members;
    const history = messages.slice(-12).map((message) =>
      `${message.from} to ${message.to}: ${message.text.slice(0, 800)}`
    ).join("\n");
    const address = recipient ? ` The owner is asking you, ${recipient.agentName}, directly.` : "";
    const post: PendingPost = {
      postId: randomUUID(),
      text,
      prompt: `Group chat with ${members.map((member) => member.agentName).join(", ")}. Reply to the owner in this room.${address}\n\nRecent room messages:\n${history}\n\nOwner: ${text}`,
      recipient,
      deliveries: recipients.map((member) => ({
        member,
        commandId: CommandId.make(randomUUID()),
        messageId: newMessageId(),
      })),
    };
    if (!recipients.length) return false;
    await deliver(post, post.deliveries);
    return !useRoomDrafts.getState().byRoom[key]?.pending;
  }

  function retry(messageId: MessageId) {
    if (!draft.pending) return;
    void deliver(draft.pending, draft.pending.deliveries.filter((delivery) => delivery.messageId === messageId));
  }

  return {
    draft,
    busy,
    send,
    directRecipient,
    retry,
    retryFailed: () => {
      if (draft.pending) void deliver(draft.pending, draft.pending.deliveries);
    },
    members,
    dismiss: () => updateDraft(key, emptyDraft),
    setText: (text: string) => updateDraft(key, { text }),
    setRecipient: (recipientId: ThreadId | "") => updateDraft(key, { recipientId }),
  };
}

export function RoomComposer({
  inputRef, draft, busy, send, retry, retryFailed, directRecipient, members, dismiss, setText, setRecipient,
}: ReturnType<typeof useRoomComposer> & { inputRef: RefObject<HTMLTextAreaElement | null> }) {
  const locked = busy || draft.pending !== null;
  const [confirmation] = useState(() => new VoiceConfirmation());
  const target = directRecipient ?? members.find(member => member.threadId === draft.recipientId);
  const audience = target ? [target] : members;
  const revision = JSON.stringify([draft.text, draft.recipientId, audience]);
  useVoiceTarget(revision);
  useEffect(() => () => confirmation.cancel(), [confirmation, revision, locked]);
  const recipient = target?.agentName ?? "everyone, " + members.length + " recipients";
  const pending=draft.pending;
  const outstanding=pending?.deliveries.map(d=>d.member.agentName+(d.error?" failed":busy?" sending":" unconfirmed")).join(", ");
  useVoiceActions(pending?[{phrases:["read team deliveries","read delivery status"],run:()=>outstanding||"No pending deliveries."}]:[]);
  useConfirmedAction("room.retry",["retry team deliveries","retry failed deliveries"],pending&&!busy&&pending.deliveries.length>0&&
    pending.deliveries.every(d=>members.some(m=>m.threadId===d.member.threadId))?{
      revision:JSON.stringify([pending.postId,pending.deliveries.map(d=>d.messageId),revision]),
      preview:"Retry unconfirmed deliveries to "+outstanding+"? Check for duplicate replies. Message: "+pending.text,
      confirm:"team retry",execute:()=>{retryFailed();return "Retry requested. Check team deliveries."}
    }:null);
  useVoiceActions(locked ? [] : [
    {
      phrases: ["draft team reply"], prefix: "draft team reply",
      run: value => {
        if (draft.text) return "Finish the current draft first.";
        if (!value || value.length > 8000) return "Provide a message up to 8000 characters.";
        setText(value);
        return "Draft for " + recipient + ". " + value;
      },
    },
    { phrases: ["read team draft"], run: () => draft.text ? recipient + ". " + draft.text : "No draft." },
    {
      phrases: ["send team message"],
      run: () => {
        if (!draft.text.trim() || !audience.length || (draft.recipientId && !target)) return "Check the message and recipient.";
        confirmation.request(revision);
        return "To " + recipient + ". " + draft.text + ". Say confirm team message within thirty seconds, or cancel team message.";
      },
    },
    { phrases: ["cancel team message"], run: () => {
      confirmation.cancel();
      return "Canceled. Your draft is saved.";
    } },
    { phrases: ["confirm team message"], run: async () => {
      if (!confirmation.consume(revision)) return "Say send team message to review the current draft first.";
      return await send() ? "Queued for " + recipient : "Delivery unconfirmed. Check the team conversation.";
    } },
    ...(!directRecipient ? members.map(member => ({
      phrases: ["address " + member.agentName], run: () => {
        setRecipient(member.threadId);
        return "To " + member.agentName;
      },
    })) : []),
  ]);
  const recipientMissing = draft.recipientId !== "" &&
    !members.some((member) => member.threadId === draft.recipientId);
  return (
    <form
      className="shrink-0 border-t border-border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <textarea
        ref={inputRef}
        aria-label={directRecipient ? `Message ${directRecipient.agentName}` : "Message the room"}
        placeholder={directRecipient ? `Message ${directRecipient.agentName}…` : "Message the room…"}
        rows={2}
        maxLength={8000}
        className="w-full resize-none rounded-xl border border-border bg-background px-3 py-2 text-[14px] focus-visible:outline-ring"
        value={draft.text}
        readOnly={locked}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void send();
          }
        }}
      />
      {draft.pending && (
        <ul aria-label="Unconfirmed deliveries" className="my-2 max-h-28 space-y-1 overflow-y-auto text-xs">
          {draft.pending.deliveries.map(({ member, messageId, error }) => (
            <li key={messageId} className="flex items-start justify-between gap-2">
              <span className="min-w-0 break-words">
                <strong>{member.agentName}</strong>
                <span className={error ? "block text-destructive" : "block text-muted-foreground"}>
                  {error ? <span role="alert">Could not send to {member.agentName}. {error}</span> : (busy ? "Sending…" : "Send status unknown")}
                </span>
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={`Retry delivery to ${member.agentName}`}
                disabled={busy}
                onClick={() => retry(messageId)}
              >
                Retry
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-1 flex items-center justify-between gap-2">
        {directRecipient ? <span className="truncate text-xs text-muted-foreground">To {directRecipient.agentName}</span> : <label className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span aria-hidden>To</span>
          <select
            aria-label="Recipients"
            className="min-w-0 max-w-full rounded-md border border-border bg-background px-2 py-1.5 text-foreground"
            disabled={locked}
            value={draft.recipientId}
            onChange={(event) => setRecipient(event.target.value as ThreadId | "")}
          >
            <option value="">Everyone · {members.length} agents</option>
            {recipientMissing && <option value={draft.recipientId} disabled>Agent unavailable</option>}
            {members.map((member) => (
              <option key={member.threadId} value={member.threadId}>{member.agentName}</option>
            ))}
          </select>
        </label>}
        {draft.pending ? (
          <div className="flex gap-1">
            <Button type="button" size="sm" disabled={busy} onClick={retryFailed}>Retry failed deliveries</Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={dismiss}>
            Dismiss
          </Button></div>
        ) : (
          <Button type="submit" size="sm" disabled={busy || recipientMissing || !draft.text.trim()}>
            Send
          </Button>
        )}
      </div>
    </form>
  );
}
