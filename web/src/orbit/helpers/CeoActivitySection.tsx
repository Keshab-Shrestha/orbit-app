import { useState } from "react";

import { ConfirmButton } from "../knowledge/controls";
import { Chip } from "../ui";
import type { CeoItem } from "./ceoActivity";

// ADR-181 (S5c). The agents and the skills that the CEO made at once. The owner sees them here and can remove any. Removing is two clicks.
// An agent that is removed loses its place in the roster, and its tasks keep their text. A skill that is removed is deleted from the Library.

export interface CeoActivitySectionProps {
  readonly items: ReadonlyArray<CeoItem>;
  readonly onRemove: (item: CeoItem) => Promise<void>;
}

export function CeoActivitySection({ items, onRemove }: CeoActivitySectionProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  if (items.length === 0) return null;
  const remove = async (item: CeoItem) => {
    setBusyId(item.id);
    await (async () => {
      await onRemove(item);
    })().finally(() => {
      setBusyId(null);
    });
  };
  return (
    <section
      aria-label="Made by your chats"
      className="mb-4 flex flex-col gap-2 rounded-[var(--orbit-radius-md)] border border-l-[3px] border-[var(--orbit-border)] border-l-[var(--orbit-accent)] bg-[var(--orbit-card-bg)] p-3.5"
    >
      <h2 className="text-[length:var(--orbit-text-body)] font-semibold text-[var(--orbit-fg)]">Made by your chats ({items.length})</h2>
      <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">Your chats made these at once. Remove any that you do not want.</p>
      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <li key={`${item.kind}:${item.id}`} className="flex flex-wrap items-center gap-2 border-t border-[var(--orbit-border-subtle)] pt-2 first:border-t-0 first:pt-0">
            <span className="font-medium text-[var(--orbit-fg)]">{item.name}</span>
            <Chip>{item.kind === "agent" ? "Agent" : "Skill"}</Chip>
            <span className="min-w-0 flex-1 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)] [overflow-wrap:anywhere]">{item.detail}</span>
            <ConfirmButton label="Remove" confirmLabel="Remove it" disabled={busyId === item.id} onConfirm={() => void remove(item)} />
          </li>
        ))}
      </ul>
    </section>
  );
}
