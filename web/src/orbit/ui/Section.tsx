import type { ReactNode } from "react";

import "../orbit.css";

export const sectionTitleClassName =
  "text-[length:var(--orbit-text-reading)] leading-snug font-semibold tracking-[-0.01em] text-[var(--orbit-fg)]";

export interface SectionProps {
  readonly title: string;
  readonly icon?: ReactNode;
  /** Right side of the section header (a button or a count). */
  readonly action?: ReactNode;
  readonly children: ReactNode;
}

/** A titled group on a page. Gaps between sections are larger than gaps inside one. */
export function Section({ title, icon, action, children }: SectionProps) {
  return (
    <section className="flex flex-col gap-3" aria-label={title}>
      <div className="flex items-center justify-between gap-3">
        <h2 className={`flex min-w-0 items-center gap-2 ${sectionTitleClassName}`}>
          {icon}
          {title}
        </h2>
        <span aria-hidden className="h-px min-w-3 flex-1 bg-border/70" />
        {action}
      </div>
      {children}
    </section>
  );
}
