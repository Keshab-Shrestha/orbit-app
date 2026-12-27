import { SELECTABLE_ROW_CLASS_NAME } from "../../synara/surfaceStyles";
import { cn } from "../../lib/utils";
import { Mono } from "../ui";
import type { AgentRowProps } from "./AgentRow";
import { AgentStateChip } from "./AgentStateChip";

/** One agent as a single line, for a long team: name, role, availability, model and open jobs. */
export function AgentCompactRow({ agent, managerName, openJobs, load, selected, onSelect }: AgentRowProps) {
  return (
    <button
      type="button"
      data-slot="agent-row-compact"
      aria-pressed={selected}
      onClick={() => onSelect(agent.id)}
      title={managerName === null ? "Reports to you" : `Reports to ${managerName}`}
      className={cn(
        "flex max-sm:flex-wrap max-sm:gap-y-1 max-sm:py-2 min-h-11 sm:min-h-9 w-full cursor-pointer items-center gap-3 px-3 text-left outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--orbit-fg)]",
        SELECTABLE_ROW_CLASS_NAME,
      )}
    >
      <span className="min-w-0 flex-1 truncate sm:w-40 sm:flex-none text-[length:var(--orbit-text-body)] font-semibold text-[var(--orbit-fg)]">{agent.name}</span>
      <span className="min-w-0 truncate text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)] max-sm:order-last max-sm:basis-full sm:flex-1">{agent.role}</span>
      {agent.model && (
        <span className="hidden max-w-[25%] truncate md:block">
          <Mono>{agent.model}</Mono>
        </span>
      )}
      <AgentStateChip status={agent.status} load={load} />
      <span className="w-14 shrink-0 text-right text-[length:var(--orbit-text-caption)] tabular-nums text-[var(--orbit-fg-2)]">{`${openJobs} open`}</span>
    </button>
  );
}
