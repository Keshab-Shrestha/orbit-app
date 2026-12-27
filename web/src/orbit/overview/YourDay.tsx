import type { Brief } from "../api";
import { formatDateTime } from "./format";

/**
 * The brief: a few short lines that Orbit makes from your counts with fixed templates. No model writes it.
 * It is made again each time the page reads it, so there is no archive.
 */
export function YourDay({ brief }: { readonly brief: Brief }) {
  return (
    <div className="flex flex-col gap-3">
      <ul className="m-0 flex list-none flex-col divide-y divide-border p-0" data-testid="brief-lines">
        {brief.lines.map((line) => (
          <li
            key={line}
            className="flex items-start gap-2 break-words py-2 first:pt-0 text-[length:var(--orbit-text-body)] leading-snug text-foreground"
          >
            <span aria-hidden="true" className="mt-1.5 size-1.5 shrink-0 rounded-full bg-muted-foreground/60" />
            <span className="min-w-0 flex-1">{line}</span>
          </li>
        ))}
      </ul>
      <p className="border-t border-[var(--orbit-border-subtle)] pt-2.5 text-[length:var(--orbit-text-caption)] tabular-nums text-[var(--orbit-fg-2)]">
        Updated from workspace counts, {formatDateTime(brief.generatedAt)}.
      </p>
    </div>
  );
}
