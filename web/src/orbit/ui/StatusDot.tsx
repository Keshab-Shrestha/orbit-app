import { useStatusLabel } from "../voice/visibleStatus";
import { cn } from "../../lib/utils";
import "../orbit.css";

export type OrbitStatusTone = "live" | "warn" | "danger" | "success" | "idle";

const TONE_COLOR: Record<OrbitStatusTone, string> = {
  live: "bg-[var(--orbit-live)] orbit-live-dot",
  warn: "bg-[var(--orbit-warn)]",
  danger: "bg-[var(--orbit-danger)]",
  success: "bg-[var(--orbit-success)]",
  idle: "bg-[var(--orbit-fg-3)]",
};

export interface StatusDotProps {
  readonly tone: OrbitStatusTone;
  /** The word that names the state. Required: a dot alone never carries meaning. */
  readonly label: string;
  readonly className?: string;
}

/** A status dot with a word beside it. Colour never stands alone. */
export function StatusDot({ tone, label, className }: StatusDotProps) {
  return (
    <span
      ref={useStatusLabel(label)}
      className={cn(
        "inline-flex items-center gap-1.5 text-[length:var(--orbit-text-caption)] font-medium text-[var(--orbit-fg-2)]",
        className,
      )}
      data-tone={tone}
    >
      <span aria-hidden="true" className={cn("size-[7px] shrink-0 rounded-full", TONE_COLOR[tone])} />
      {label}
    </span>
  );
}
