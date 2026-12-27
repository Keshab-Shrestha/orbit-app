import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import "../orbit.css";

const LINE_CLASS =
  "rounded-[var(--orbit-radius-sm)] border border-[color-mix(in_srgb,var(--orbit-danger)_26%,transparent)] bg-[var(--orbit-danger-soft)] px-3 py-2 text-[length:var(--orbit-text-body)] leading-5 text-[var(--orbit-danger)]";

/**
 * The one error line under a control or in a list. It shows nothing when there is no text.
 * With `onRetry` it also shows a "Try again" button.
 */
export function ErrorLine({
  children,
  onRetry,
}: {
  readonly children?: ReactNode;
  readonly onRetry?: (() => void) | undefined;
}) {
  if (children === null || children === undefined || children === false || children === "") return null;
  if (!onRetry) {
    return (
      <p role="alert" data-slot="orbit-error-line" className={LINE_CLASS}>
        {children}
      </p>
    );
  }
  return (
    <div role="alert" data-slot="orbit-error-line" className={`flex flex-wrap items-center gap-3 ${LINE_CLASS}`}>
      <span className="min-w-0 flex-1">{children}</span>
      <Button size="orbit" variant="outline" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
