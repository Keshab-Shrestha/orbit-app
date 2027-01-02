// ADR-181 (S5). A chat that the owner started acts as the CEO. Only such a chat may make an agent at once (`agent create`).
// The rule is code, not text: the model cannot claim it. The caller of the tool is a chat, and its shell says who made it.

/** The part of a chat shell that the rule reads. */
export interface ChatOrigin {
  readonly createdBy: string;
  readonly creationSource: string;
  readonly lineage: { readonly relationshipToParent: string | null };
  readonly delegatedFrom?: unknown;
}

export const isOwnerChat = (chat: ChatOrigin): boolean =>
  chat.createdBy === "user" &&
  (chat.creationSource === "web" || chat.creationSource === "mobile") &&
  chat.lineage.relationshipToParent === null &&
  chat.delegatedFrom == null;

// Raised-manager rule: CEO talks only to the lead manager of a project.
export function isLeadManagerChat(chat: ChatOrigin, leadManagerId: string | null, chatManagerId: string | null): boolean {
  return isOwnerChat(chat) && leadManagerId !== null && chatManagerId === leadManagerId;
}
