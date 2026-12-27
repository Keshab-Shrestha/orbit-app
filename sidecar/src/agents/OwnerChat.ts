// ADR-181 (S5). A chat that the owner started acts as the CEO. Only such a chat may make an agent at once (`agent create`).
// The rule is code, not text: the model cannot claim it. The caller of the tool is a chat, and its shell says who made it.

/** The part of a chat shell that the rule reads. */
export interface ChatOrigin {
  readonly createdBy: string;
  readonly creationSource: string;
  readonly lineage: { readonly relationshipToParent: string | null };
  readonly delegatedFrom?: unknown;
}

/**
 * True for a chat that a user made in the app (web or mobile), that has no parent chat (no fork, no subagent) and that no agent delegated.
 * A chat that `agent run`, `delegate_task` or `create_threads` made is not the owner's chat. A chat that is the run of a Board task is not either:
 * the caller checks that, because the shell does not say it.
 */
export const isOwnerChat = (chat: ChatOrigin): boolean =>
  chat.createdBy === "user" &&
  (chat.creationSource === "web" || chat.creationSource === "mobile") &&
  chat.lineage.relationshipToParent === null &&
  chat.delegatedFrom == null;
