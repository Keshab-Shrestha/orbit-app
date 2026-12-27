import { KANBAN_CARD_CLASS_NAME } from "../../synara/surfaceStyles";
import type { Task } from "../api";
import { cn } from "../../lib/utils";
import { Chip, Mono, StatusDot } from "../ui";
import { Button } from "../../components/ui/button";
import { parseStepLabels, stepLabels } from "../workflows/workflowRun";
import { age, taskTone } from "./format";
import type { RunView } from "./taskRun";
import { actionsFor, type TaskAction } from "./transitions";

export interface TaskCardProps {
  readonly task: Task;
  readonly agentName: string | null;
  readonly now: Date;
  readonly dragging?: boolean;
  /** The state of the thread of the latest run of this task, when it has a run (ADR-079). */
  readonly run?: RunView | null;
  readonly onOpen: (id: string) => void;
  readonly onAction: (task: Task, action: TaskAction) => void;
}

/** One task on the Board. The title opens the details. Actions are plain buttons. */
export function TaskCard({
  task,
  agentName,
  now,
  dragging = false,
  run = null,
  onOpen,
  onAction,
}: TaskCardProps) {
  const tone = taskTone(task.state);
  const needsYou = task.state === "needs-you";
  const reviewable = needsYou && (run?.tone === "success" || run?.label === "Earlier run");
  const workflow = parseStepLabels(task.labels);
  const workflowLabels = workflow ? stepLabels(workflow.workflowId, workflow.runKey, workflow.step) : [];
  const labels = task.labels.filter((label) => !workflowLabels.includes(label));
  return (
    <article
      data-slot="task-card"
      data-task-tone={tone.tone}
      data-task-id={task.id}
      aria-label={task.title}
      className={cn(
        KANBAN_CARD_CLASS_NAME,
        "cursor-grab touch-pan-y select-none active:cursor-grabbing",
        dragging && "scale-[0.98] opacity-40 shadow-none",
      )}
    >
      {needsYou ? <StatusDot tone={tone.tone} label={tone.label} /> : null}
      <button
        type="button"
        onClick={() => onOpen(task.id)}
        className="line-clamp-2 cursor-pointer rounded-xs text-left text-ui leading-snug font-medium text-[var(--orbit-fg)] [overflow-wrap:anywhere] outline-none focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)]"
      >
        {task.title}
      </button>
      <div className="flex items-center justify-between gap-2 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
        <span className="min-w-0 truncate font-medium">{agentName ?? "Not assigned"}</span>
        <Mono>{age(task.updatedAt, now)}</Mono>
      </div>
      {task.rating !== null ? (
        <Chip title={`Rated ${task.rating} of 5`}>★ {task.rating}</Chip>
      ) : null}
      {run ? <StatusDot tone={run.tone} label={`Run: ${run.label}`} /> : null}
      {task.state === "failed" ? <StatusDot tone={tone.tone} label={tone.label} /> : null}
      {workflow || labels.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {workflow && <Chip className="text-[length:var(--orbit-text-caption)]">Workflow · Step {workflow.step}</Chip>}
          {labels.slice(0, workflow ? 2 : 3).map((label) => (
            <Chip key={label} title={label} className="min-w-0 max-w-full text-[length:var(--orbit-text-caption)]">
              <span className="truncate">{label}</span>
            </Chip>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-1.5 border-t border-[var(--orbit-border-subtle)] pt-2">
        {reviewable && <Button size="orbit" variant="outline" onClick={() => onOpen(task.id)}>Review</Button>}
        {(reviewable ? [] : actionsFor(task.state)).map((action) => (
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
        <Button
          size="orbit"
          variant="ghost"
          className="ml-auto h-6 px-2 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]"
          onClick={() => onOpen(task.id)}
        >
          Note
        </Button>
      </div>
    </article>
  );
}
