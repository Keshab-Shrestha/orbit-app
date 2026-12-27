import type { AgentStatus } from "../api";
import { cn } from "../../lib/utils";
import type { AgentLoad } from "./agentLoad";
import { agentChip } from "./format";

const CHIP_TONE = {
  live: "border-[color-mix(in_srgb,var(--orbit-live)_40%,transparent)] bg-[color-mix(in_srgb,var(--orbit-live)_12%,transparent)] text-[var(--orbit-fg)]",
  danger: "border-[color-mix(in_srgb,var(--orbit-danger)_45%,transparent)] bg-[var(--orbit-danger-soft)] text-[var(--orbit-danger)]",
  success: "border-[color-mix(in_srgb,var(--orbit-success)_40%,transparent)] bg-[var(--orbit-success-soft)] text-[var(--orbit-success)]",
  warn: "border-[color-mix(in_srgb,var(--orbit-warn)_40%,transparent)] bg-[var(--orbit-warn-soft)] text-[var(--orbit-warn)]",
  idle: "border-[var(--orbit-border)] bg-transparent text-[var(--orbit-fg-2)]",
} as const;

const DOT_TONE = {
  live: "bg-[var(--orbit-live)] orbit-live-dot",
  danger: "bg-[var(--orbit-danger)]",
  success: "bg-[var(--orbit-success)]",
  warn: "bg-[var(--orbit-warn)]",
  idle: "bg-[var(--orbit-fg-3)]",
} as const;

/** The agent's state as a chip (the load, when known): dot plus word, 12 px. The word carries the meaning, not the color. */
export function AgentStateChip({ status, load, className }: { readonly status: AgentStatus; readonly load?: AgentLoad | undefined; readonly className?: string }) {
  const { tone, label } = agentChip(status, load);
  return (
    <span
      data-slot="agent-state"
      data-tone={tone}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[length:var(--orbit-text-caption)] leading-4 font-medium",
        CHIP_TONE[tone],
        className,
      )}
    >
      <span aria-hidden="true" className={cn("size-[7px] shrink-0 rounded-full", DOT_TONE[tone])} />
      {label}
    </span>
  );
}
