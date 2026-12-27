import { KANBAN_CARD_CLASS_NAME } from "../../synara/surfaceStyles";
import type { Agent, Task } from "../api";
import { cn } from "../../lib/utils";
import { Button } from "../../components/ui/button";
import { Mono, StatusDot } from "../ui";

import type { GoalEntry } from "./boardViews";
import { age, agentChip, taskTone } from "./format";
import { subtaskProgress } from "./subtasks";
import { GOAL_STATUS_LABEL, holdsForSplit, pendingGoalStatus } from "./goalModel";
import { GoalPanel } from "./GoalPanel";
import { actionsFor, type TaskAction } from "./transitions";

export interface GoalCardProps {
  readonly entry: GoalEntry;
  /** The manager of the goal, or null when it has none. */
  readonly agent: Agent | null;
  readonly agentNameOf: (agentId: string | null) => string;
  readonly now: Date;
  /** Every task, for the state of the portions of the split. */
  readonly tasks?: ReadonlyArray<Task>;
  readonly dragging?: boolean;
  readonly onOpen: (id: string) => void;
  readonly onAction: (task: Task, action: TaskAction) => void;
}

/** A task with subtasks: progress, the ones that need you, and one row per subtask. */
export function GoalCard({ entry, agent, agentNameOf, now, tasks = [], dragging = false, onOpen, onAction }: GoalCardProps) {
  const { task, goal, children, done, total, needsYou, failed } = entry;
  const pending = pendingGoalStatus(goal);
  return (
    <article
      data-slot="goal-card"
      data-task-id={task.id}
      aria-label={`Goal: ${task.title}`}
      className={cn(
        KANBAN_CARD_CLASS_NAME,
        "cursor-grab touch-pan-y select-none active:cursor-grabbing",
        dragging && "scale-[0.98] opacity-40 shadow-none",
      )}
    >
      <button
        type="button"
        onClick={() => onOpen(task.id)}
        className="line-clamp-3 cursor-pointer rounded-xs text-left text-[length:var(--orbit-text-reading)] leading-snug font-medium text-[var(--orbit-fg)] [overflow-wrap:anywhere] outline-none focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)]"
      >
        {task.title}
      </button>
      <div className="flex flex-wrap items-center gap-3 [&>:last-child]:ml-auto text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate font-medium">{agentNameOf(task.agentId)}</span>
          {agent && <span className="text-muted-foreground">· {agentChip(agent.status).label}</span>}
        </span>
        {goal ? <span className="text-muted-foreground">{goal.status === "proposed" && goal.portions.some((p) => p.approved) ? "Partially approved" : pending?.label ?? GOAL_STATUS_LABEL[goal.status]}</span> : null}
        <Mono>{age(task.updatedAt, now)}</Mono>
      </div>
      {total > 0 ? (
        <>
          <div
            role="progressbar"
            aria-label={`Progress of ${task.title}`}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={done}
            aria-valuetext={subtaskProgress(children)}
            className="h-1 overflow-hidden rounded-full bg-[var(--orbit-inset-bg-hover)]"
          >
            <div className="h-full bg-[var(--orbit-success)]" style={{ width: `${(done / total) * 100}%` }} />
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
            <span>{subtaskProgress(children)}</span>
            {needsYou > 0 ? <span className="text-[var(--orbit-warn)]">· {needsYou} awaiting input</span> : null}
            {failed > 0 ? <span className="text-[var(--orbit-danger)]">· {failed} failed</span> : null}
          </div>
          <ul aria-label={`Subtasks of ${task.title}`} className="flex flex-col gap-1 border-t border-[var(--orbit-border-subtle)] pt-2">
            {children.map((child) => {
              const tone = taskTone(child.state);
              return (
                <li key={child.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-[length:var(--orbit-text-caption)]">
                  <button type="button" aria-label={`Open ${child.title}`} onClick={() => onOpen(child.id)}
                    className="rounded-xs text-left font-medium text-[var(--orbit-fg)] text-[length:var(--orbit-text-body)] hover:underline underline-offset-4 [overflow-wrap:anywhere]">
                    {child.title}
                  </button>
                  <div className="flex flex-wrap items-center gap-x-2">
                    <span className="text-[var(--orbit-fg-2)] [overflow-wrap:anywhere]">{agentNameOf(child.agentId)}</span>
                    <StatusDot tone={tone.tone} label={tone.label} />
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
      {goal ? (
        <div className="border-t border-[var(--orbit-border-subtle)] pt-2">
          <GoalPanel goal={goal} tasks={tasks} compactApproved={total > 0} />
        </div>
      ) : null}
      <div className="flex flex-wrap gap-1.5 border-t border-[var(--orbit-border-subtle)] pt-2">
        {(holdsForSplit(goal) ? [] : actionsFor(task.state)).filter(action => !pending || action.to !== "done").map((action) => (
          <Button
            size="orbit"
            variant="outline"
            key={action.id}
            className="h-6 px-2.5 text-[length:var(--orbit-text-caption)]"
            onClick={() => onAction(task, action)}
          >
            {action.label}
          </Button>
        ))}
      </div>
    </article>
  );
}
