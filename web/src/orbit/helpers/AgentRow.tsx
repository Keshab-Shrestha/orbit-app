import { SELECTABLE_ROW_CLASS_NAME, SETTINGS_CARD_ROW_CLASS_NAME } from "../../synara/surfaceStyles";
import type { Agent } from "../api";
import { cn } from "../../lib/utils";
import { Mono } from "../ui";
import type { AgentLoad } from "./agentLoad";
import { AgentStateChip } from "./AgentStateChip";

export interface AgentRowProps {
  readonly agent: Agent;
  readonly managerName: string | null;
  readonly openJobs: number;
  readonly load?: AgentLoad | undefined;
  readonly selected: boolean;
  readonly onSelect: (id: string) => void;
}

/** One agent in the roster: name, role, availability, model, manager and open jobs. */
export function AgentRow({ agent, managerName, openJobs, load, selected, onSelect }: AgentRowProps) {
  return (
    <button
      type="button"
      data-slot="agent-row"
      aria-pressed={selected}
      onClick={() => onSelect(agent.id)}
      className={cn(
        SELECTABLE_ROW_CLASS_NAME,
        SETTINGS_CARD_ROW_CLASS_NAME,
        "flex w-full cursor-pointer items-start gap-3",
      )}
    >
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-center justify-between gap-2">
          <span className="truncate text-ui-lg font-semibold text-foreground">{agent.name}</span>
          <AgentStateChip status={agent.status} load={load} />
        </span>
        <span className="truncate text-ui-sm text-muted-foreground">{agent.role}</span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ui-xs text-muted-foreground">
          <Mono>{agent.model ?? "default model"}</Mono>
          <span>{managerName === null ? "Reports to you" : `Reports to ${managerName}`}</span>
          <span className="tabular-nums">{`${openJobs} open ${openJobs === 1 ? "job" : "jobs"}`}</span>
        </span>
      </span>
    </button>
  );
}
