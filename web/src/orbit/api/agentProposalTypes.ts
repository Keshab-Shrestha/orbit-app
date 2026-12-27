// Agent proposals (ADR-146): a new agent that an agent proposes. Nothing exists until the owner approves it on the Agents page.
// The shapes match core/API.md, section Agent proposals.
import type { Agent, AgentTier, Id } from "./types";

/** What an agent proposes. The owner changes the rest after approval. */
export interface AgentProposal {
  readonly id: Id;
  readonly name: string;
  readonly role: string;
  /** Never "ceo". */
  readonly tier: AgentTier;
  readonly department: string | null;
  /** The agent that the new agent will report to, or null. */
  readonly reportsTo: Id | null;
  /** The name of that agent now, so the card can say it. */
  readonly reportsToName: string | null;
  /** Markdown. */
  readonly soul: string;
  /** Epoch milliseconds. */
  readonly createdAt: number;
  readonly worker?: { readonly name: string; readonly role: string; readonly soul: string | null };
}

/** The owner's side. No call makes a proposal: only an agent does, through the helper socket. */
export interface AgentProposalsApi {
  list(): Promise<ReadonlyArray<AgentProposal>>;
  /** Makes the proposed agents and resolves with the first one. */
  approve(id: Id): Promise<Agent>;
  reject(id: Id): Promise<void>;
}
