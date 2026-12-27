import type { ComputerOutcome } from "../computer/ComputerClient.ts";

// ADR-102. `reply_draft` saves a draft that waits for the owner. It never sends. The store holds the rules (lengths, the cap, a repeat by source).
// These helpers are pure. They build the socket command and word every outcome. No outcome repeats the draft text or the message.

export const MESSAGE_EXCERPT_MAX = 1_000;

export interface ReplyDraftInput {
  readonly channel: string;
  readonly from?: string | undefined;
  readonly message: string;
  readonly text: string;
  readonly sourceRef?: string | undefined;
}

export interface ReplyDraftText {
  readonly ok: boolean;
  readonly text: string;
}

export type ReplyDraftCommand = {
  readonly cmd: "reply_draft";
  readonly channel: string;
  readonly from?: string;
  readonly message: string;
  readonly text: string;
  readonly source_ref?: string;
};

const missing = (field: string): ReplyDraftText => ({
  ok: false,
  text: `reply_draft needs a "${field}" that is not empty. Fix it and call reply_draft again.`,
});

/** The first 1000 characters (code points), so a cut never splits a character. A longer message is cut, not refused. */
const cut = (message: string): string => Array.from(message).slice(0, MESSAGE_EXCERPT_MAX).join("");

/** The socket command for a tool call, or the words that say what is missing. */
export const toReplyDraftCommand = (input: ReplyDraftInput): ReplyDraftCommand | ReplyDraftText => {
  const channel = input.channel.trim();
  if (channel === "") return missing("channel");
  const message = cut(input.message.trim());
  if (message === "") return missing("message");
  const text = input.text.trim();
  if (text === "") return missing("text");
  const from = input.from?.trim();
  const sourceRef = input.sourceRef?.trim();
  return {
    cmd: "reply_draft",
    channel,
    ...(from ? { from } : {}),
    message,
    text,
    ...(sourceRef ? { source_ref: sourceRef } : {}),
  };
};

const UNAVAILABLE: ReplyDraftText = {
  ok: false,
  text: "Reply drafts are not available now (the Orbit helper is not connected). Tell the owner. Do not try again.",
};

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** One outcome of the helper socket, in words for the model. */
export const describeReplyDraft = (outcome: ComputerOutcome): ReplyDraftText => {
  if (outcome.kind === "unavailable") return UNAVAILABLE;
  const reply = outcome.reply;
  if (reply.ok !== true) {
    switch (reply.code) {
      case "BAD_REQUEST":
        return { ok: false, text: `${str(reply.message)} Fix it and call reply_draft again.` };
      case "STORE_UNAVAILABLE":
      case "INTERNAL":
        return { ok: false, text: "The Orbit store failed, so no draft was saved. Tell the owner. Do not try again." };
      default:
        return UNAVAILABLE;
    }
  }
  switch (reply.state) {
    case "saved":
      return { ok: true, text: "Draft saved. The owner reads it on the Replies page. Nothing was sent. Do not save it again." };
    case "known":
      return { ok: true, text: "A draft for this message exists already (the owner may have dismissed it). Nothing changed. Do not try again." };
    case "full":
      return { ok: true, text: "The Replies page holds the most drafts. The owner must clear some first. Nothing was saved. Do not try again." };
    default:
      return UNAVAILABLE;
  }
};
