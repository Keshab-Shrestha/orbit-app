import { RAISED_CARD_CLASS_NAME } from "../../synara/surfaceStyles";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import type { AgentProposal } from "../api/agentProposalTypes";
import { Chip } from "../ui";

// ADR-146. A new agent that an agent proposed. It does not exist until the owner approves it here. After approval it is a normal agent for the
// whole app: the owner opens it in the roster and changes its soul, model and tools.

export interface ProposedAgentsProps {
  readonly proposals: ReadonlyArray<AgentProposal>;
  readonly onApprove: (proposal: AgentProposal) => Promise<void>;
  readonly onReject: (proposal: AgentProposal) => Promise<void>;
}

export function ProposedAgents({ proposals, onApprove, onReject }: ProposedAgentsProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  if (proposals.length === 0) return null;
  const act = async (id: string, job: () => Promise<void>) => {
    setBusyId(id);
    await (async () => {
      await job();
    })().finally(() => {
      setBusyId(null);
    });
  };
  return (
    <details
      aria-label="Proposed agents"
      className={`mb-4 flex flex-col gap-2 px-3 py-2.5 ${RAISED_CARD_CLASS_NAME}` }
    >
      <summary className="cursor-pointer text-[length:var(--orbit-text-body)] font-semibold text-[var(--orbit-fg)]">Proposed agents ({proposals.length})</summary>
      <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">An agent asks for these. Nothing exists until you approve.</p>
      <ul className="flex flex-col gap-2">
        {proposals.map((proposal) => {
          const manager = proposal.reportsToName;
          const soulText = proposal.soul.trim();
          return (
            <li key={proposal.id} className="flex flex-col gap-1.5 border-t border-[var(--orbit-border-subtle)] pt-2 first:border-t-0 first:pt-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-[var(--orbit-fg)]">{proposal.name}</span>
                <Chip>{proposal.tier === "manager" ? "Manager" : "Agent"}</Chip>
                {proposal.department ? <Chip>{proposal.department}</Chip> : null}
                {manager ? <Chip>Reports to {manager}</Chip> : null}
              </div>
              <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)] [overflow-wrap:anywhere]">{proposal.role}</p>
              {soulText === "" ? null : (
                <details className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
                  <summary className="cursor-pointer">Soul</summary>
                  <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{soulText}</p>
                </details>
              )}
              {proposal.worker ? (
                <div className="flex flex-col gap-1 rounded-md bg-muted px-3 py-2 text-[length:var(--orbit-text-caption)]">
                  <p className="font-medium text-[var(--orbit-fg)]">{proposal.worker.name} reports to {proposal.name}</p>
                  <p className="text-[var(--orbit-fg-2)] [overflow-wrap:anywhere]">{proposal.worker.role}</p>
                  {proposal.worker.soul ? (
                    <details className="text-[var(--orbit-fg-2)]">
                      <summary className="cursor-pointer">Worker soul</summary>
                      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{proposal.worker.soul}</p>
                    </details>
                  ) : null}
                </div>
              ) : null}
              <div className="flex gap-1.5">
                <Button size="orbit" variant="default" disabled={busyId === proposal.id} onClick={() => void act(proposal.id, () => onApprove(proposal))}>
                  {proposal.worker ? "Approve both" : "Approve"}
                </Button>
                <Button size="orbit" variant="outline" disabled={busyId === proposal.id} onClick={() => void act(proposal.id, () => onReject(proposal))}>
                  {proposal.worker ? "Reject both" : "Reject"}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
