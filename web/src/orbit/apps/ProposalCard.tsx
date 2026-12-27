import { useState } from "react";

import type { AppProposal, AppProposalPage } from "../api";
import { Button } from "../../components/ui/button";
import { Card } from "../ui";

/** What the card says an agent wants. */
export function proposalHeadline(proposal: AppProposal): string {
  if (proposal.action === "create") return `New artifact: ${proposal.name ?? "App"}`;
  if (proposal.action === "update") return `Change the artifact ${proposal.appName ?? proposal.appId ?? ""}`.trim();
  return `Remove the artifact ${proposal.appName ?? proposal.appId ?? ""}`.trim();
}

function consequence(proposal: AppProposal): string {
  if (proposal.action === "create") return "It is added to your artifacts. It runs in a locked box with no network and no files.";
  if (proposal.action === "update") return "The page is replaced. The notes of the artifact stay.";
  return "The artifact and its notes are deleted for good.";
}

const kb = (text: string) => `${Math.max(1, Math.round(new TextEncoder().encode(text).length / 1000))} KB`;

export interface ProposalCardProps {
  readonly proposal: AppProposal;
  readonly busy: boolean;
  readonly loadPage: (id: string) => Promise<AppProposalPage>;
  readonly onApprove: (proposal: AppProposal) => void;
  readonly onReject: (proposal: AppProposal) => void;
}

/** One proposal from an agent. Nothing changes until the owner presses the first button. */
export function ProposalCard({ proposal, busy, loadPage, onApprove, onReject }: ProposalCardProps) {
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const remove = proposal.action === "remove";
  const toggle = async () => {
    if (code !== null) return setCode(null);
    try {
      setCode((await loadPage(proposal.id)).html ?? "");
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The page did not load.");
    }
  };
  return (
    <Card className="flex flex-col gap-3" data-proposal-action={proposal.action}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="min-w-0 break-words text-[length:var(--orbit-text-body)] font-semibold">{proposalHeadline(proposal)}</h3>
      </div>
      {proposal.description ? <p className="break-words text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">{proposal.description}</p> : null}
      <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">{consequence(proposal)}</p>
      {code !== null ? (
        <pre aria-label="Page code" className="max-h-64 overflow-auto rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] p-3 font-[family-name:var(--orbit-font-mono)] text-[length:var(--orbit-text-caption)] whitespace-pre-wrap break-all">
          {code}
        </pre>
      ) : null}
      {error ? <p role="alert" className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-danger)]">{error}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="orbit" variant={remove ? "destructive" : "default"} disabled={busy} onClick={() => onApprove(proposal)}>
          {remove ? "Remove it" : proposal.action === "update" ? "Approve change" : "Add artifact"}
        </Button>
        <Button size="orbit" variant="outline" disabled={busy} onClick={() => onReject(proposal)}>
          Reject
        </Button>
        {remove ? null : (
          <Button size="orbit" variant="ghost" onClick={() => void toggle()}>
            {code === null ? "Show code" : `Hide code (${kb(code)})`}
          </Button>
        )}
      </div>
    </Card>
  );
}
