import { Monitor } from "lucide-react";

import type { ScreenMemoryEntry } from "../api";
import { Chip, EmptyState, Mono } from "../ui";
import { ConfirmButton } from "./controls";

/** Displays apps whose UI controls and verified batch workflows Orbit has learned during screen sessions. */
export function ScreenMemoryList({
  entries,
  busy,
  onForget,
}: {
  readonly entries: ReadonlyArray<ScreenMemoryEntry>;
  readonly busy: boolean;
  readonly onForget: (appKey: string) => void;
}) {
  if (entries.length === 0) {
    return (
      <EmptyState
        title="No apps learned yet"
        description="When Orbit uses computer control, it remembers non-sensitive controls and verified workflows here so future tasks run faster."
      />
    );
  }
  return (
    <ul className="divide-y divide-[var(--orbit-border)] rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)]">
      {entries.map((entry) => (
        <li key={entry.appKey} className="flex flex-wrap items-start justify-between gap-3 px-3 py-2.5">
          <div className="min-w-0 flex-1 basis-60">
            <div className="flex flex-wrap items-center gap-2">
              <Monitor aria-hidden="true" className="size-3.5 text-[var(--orbit-fg-2)]" />
              <Mono className="text-[var(--orbit-fg)]">{entry.appKey}</Mono>
              <Chip>{entry.seenCount} {entry.seenCount === 1 ? "visit" : "visits"}</Chip>
              {entry.recipes.length > 0 ? <Chip>{entry.recipes.length} {entry.recipes.length === 1 ? "workflow" : "workflows"}</Chip> : null}
            </div>
            {entry.controls.length > 0 ? (
              <p className="mt-1.5 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
                Landmarks:{" "}
                {entry.controls
                  .slice(0, 8)
                  .map((c) => `"${c.label}"`)
                  .join(", ")}
              </p>
            ) : null}
            {entry.recipes.length > 0 ? (
              <ul className="mt-1 space-y-0.5 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
                {entry.recipes.slice(0, 3).map((recipe, idx) => (
                  <li key={`${recipe.goal}-${idx}`} className="truncate">
                    • {recipe.goal}:{" "}
                    {recipe.steps
                      .slice(0, 6)
                      .map((s) => (s.label ? `${s.kind} "${s.label}"` : s.kind))
                      .join(" -> ")}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <ConfirmButton
            label="Forget"
            confirmLabel={`Forget ${entry.appKey}`}
            disabled={busy}
            onConfirm={() => onForget(entry.appKey)}
          />
        </li>
      ))}
    </ul>
  );
}
