import { EmptyArtwork, type Motif } from "../../motion/EmptyArtwork";
import { useStatusLabel } from "../voice/visibleStatus";
import type { ReactNode } from "react";

import { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyContent } from "../../components/ui/empty";

export interface EmptyStateProps {
  /** Short headline. */
  readonly title: string;
  readonly motif?: Motif;
  /** One sentence that says why the page is empty and what to do first. */
  readonly description: string;
  /** One action (a button). */
  readonly action?: ReactNode;
}

/** The empty state of a list or page: headline, one sentence, one action. */
export function EmptyState({ title, description, action, motif }: EmptyStateProps) {
  return (
    <Empty data-slot="orbit-empty-state" className="rounded-(--surface-radius) border border-(--surface-border) bg-card px-(--box-padding) py-8 md:py-10 gap-4">
      {motif && <EmptyArtwork motif={motif} />}
      <EmptyHeader className="max-w-[42ch] gap-1.5">
        <EmptyTitle><span ref={useStatusLabel(title)}>{title}</span></EmptyTitle>
        <EmptyDescription className="text-[length:var(--orbit-text-body)] text-muted-foreground">{description}</EmptyDescription>
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}
