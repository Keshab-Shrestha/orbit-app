import type { ComputerOutcome } from "../computer/ComputerClient.ts";

// ADR-085. `remember` queues one fact for owner review. The store holds the rules: secrets, repeats, forgotten facts and the cap.
// These helpers are pure. They build the socket command from the tool input and word every outcome so the model knows what happened.

export interface RememberInput {
  readonly text: string;
  readonly source?: string | undefined;
}

export interface RememberText {
  readonly ok: boolean;
  readonly text: string;
}

export type RememberCommand = {
  readonly cmd: "remember";
  readonly text: string;
  readonly source?: string;
};

/** The socket command for a tool call, or the words that say what is missing. */
export const toRememberCommand = (input: RememberInput): RememberCommand | RememberText => {
  const text = input.text.trim();
  if (text === "") return { ok: false, text: 'remember needs a "text": one short fact. Fix it and call remember again.' };
  const source = input.source?.trim();
  return { cmd: "remember", text, ...(source ? { source } : {}) };
};

const UNAVAILABLE: RememberText = {
  ok: false,
  text: "Memory is not available now (the Orbit helper is not connected). Tell the owner. Do not try again.",
};

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** One outcome of the helper socket, in words for the model. */
export const describeRemember = (outcome: ComputerOutcome): RememberText => {
  if (outcome.kind === "unavailable") return UNAVAILABLE;
  const reply = outcome.reply;
  if (reply.ok !== true) {
    switch (reply.code) {
      case "BAD_REQUEST":
        return { ok: false, text: str(reply.message) };
      case "STORE_UNAVAILABLE":
      case "INTERNAL":
        return { ok: false, text: "The Orbit store failed, so nothing was saved. Tell the owner. Do not try again." };
      default:
        return UNAVAILABLE;
    }
  }
  if (reply.state === "proposed") {
    return { ok: true, text: "Queued for review on the Memory page. Orbit can recall the fact after the owner keeps it." };
  }
  if (reply.state === "saved") {
    return { ok: true, text: "Saved to memory. The owner can forget it on the Memory page. Do not save it again, and do not mention it unless it helps." };
  }
  // known, full or secret: the hub says why nothing was added. This is not an error, and the model must not retry.
  return { ok: true, text: `${str(reply.message)} Nothing was added. Do not try again.` };
};
