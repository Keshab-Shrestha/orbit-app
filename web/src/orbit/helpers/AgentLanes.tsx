import type { Agent } from "../api";
import { Button } from "../../components/ui/button";
import { StatusDot } from "../ui";
import { AgentStateChip } from "./AgentStateChip";
import type { AgentLane } from "./boardViews";
import { age, taskTone } from "./format";

/** One column per agent. A card opens the drawer. No drag here. */
export function AgentLanes({ lanes, now, onOpen }: { readonly lanes: ReadonlyArray<AgentLane>; readonly now: Date; readonly onOpen: (id: string) => void }) {
  return (
    <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] items-start gap-3">
      {lanes.map((lane) => (
        <AgentColumn key={lane.agent?.id ?? "none"} lane={lane} now={now} onOpen={onOpen} />
      ))}
    </div>
  );
}

const roleLine = (agent: Agent, isManager: boolean) => (isManager ? `${agent.role} (manager)` : agent.role);

function AgentColumn({ lane, now, onOpen }: { readonly lane: AgentLane; readonly now: Date; readonly onOpen: (id: string) => void }) {
  const { agent, tasks } = lane;
  const name = agent?.name ?? "No agent";
  return (
    <section
      data-agent-lane={agent?.id ?? "none"}
      aria-label={`${name} lane`}
      className="flex min-w-0 flex-col gap-2.5 rounded-[var(--orbit-radius-lg)] border border-[var(--orbit-border-subtle)] bg-[var(--orbit-inset-bg)] p-2.5"
    >
      <header className="flex flex-col gap-1 px-1.5 pt-1">
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-[length:var(--orbit-text-body)] font-semibold text-[var(--orbit-fg)]">{name}</span>
          <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full border border-[var(--orbit-border)] bg-[var(--orbit-inset-bg-hover)] px-1.5 text-[length:var(--orbit-text-caption)] font-medium tabular-nums text-[var(--orbit-fg)]">
            {tasks.length}
          </span>
        </div>
        {agent ? (
          <div className="flex flex-wrap items-center gap-2 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
            <span className="min-w-0 truncate">{roleLine(agent, lane.isManager)}</span>
            <AgentStateChip status={agent.status} />
          </div>
        ) : (
          <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">Not assigned to an agent</p>
        )}
      </header>
      {tasks.length === 0 ? (
        <p className="px-1.5 py-4 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">Nothing here.</p>
      ) : (
        <ul aria-label={`Tasks of ${name}`} className="flex flex-col gap-2">
          {tasks.map(({ task, goal }) => {
            const tone = taskTone(task.state);
            return (
              <li
                key={task.id}
                data-task-id={task.id}
                className="flex flex-col gap-1.5 rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] bg-[var(--orbit-card-bg)] p-3"
              >
                <button
                  type="button"
                  onClick={() => onOpen(task.id)}
                  className="line-clamp-3 cursor-pointer rounded-xs text-left text-[length:var(--orbit-text-reading)] leading-snug font-semibold text-[var(--orbit-fg)] [overflow-wrap:anywhere] outline-none focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)]"
                >
                  {task.title}
                </button>
                <div className="flex items-center justify-between gap-2">
                  <StatusDot tone={tone.tone} label={tone.label} />
                  <span className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">{age(task.updatedAt, now)}</span>
                </div>
                {goal ? (
                  <Button
                    size="orbit"
                    variant="ghost"
                    onClick={() => onOpen(goal.id)}
                    className="h-auto justify-start px-0 py-0 text-left text-[length:var(--orbit-text-caption)] font-normal text-[var(--orbit-fg-2)] underline underline-offset-4 [overflow-wrap:anywhere]"
                  >
                    in {goal.title}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
