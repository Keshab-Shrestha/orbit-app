import { RAISED_CARD_CLASS_NAME } from "../../synara/surfaceStyles";
import { Clock, Hand, Plus, Zap } from "lucide-react";
import type { HTMLAttributes } from "react";

import type { WorkflowStep, WorkflowTrigger } from "../api";
import { cn } from "../../lib/utils";
import { StatusDot, type OrbitStatusTone } from "../ui";
import { formatRunTime, triggerWords } from "./format";
import { ADD_SIZE, NODE_H, NODE_W, type Point } from "./geometry";

/** How a node stands in a test run. "waiting" shows nothing. */
export type NodeRunState = "waiting" | "running" | "ok" | "failed" | "skipped";

const RUN_WORD: Record<Exclude<NodeRunState, "waiting">, string> = {
  running: "Running",
  ok: "Done",
  failed: "Failed",
  skipped: "Skipped",
};
const RUN_TONE: Record<Exclude<NodeRunState, "waiting">, OrbitStatusTone> = {
  running: "live",
  ok: "success",
  failed: "danger",
  skipped: "idle",
};

/** Pointer and key handlers the canvas gives to a node. */
export type NodeHandlers = Pick<
  HTMLAttributes<HTMLDivElement>,
  "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel" | "onKeyDown"
>;

interface FrameProps {
  readonly nodeId: string;
  readonly position: Point;
  readonly selected: boolean;
  readonly draggable: boolean;
  readonly label: string;
  readonly title?: string;
  readonly handlers?: NodeHandlers;
  readonly hasIn: boolean;
  readonly children: React.ReactNode;
}

function Port({ side }: { readonly side: "in" | "out" }) {
  return (
    <span
      aria-hidden="true"
      data-port={side}
      className={cn(
        "absolute top-1/2 size-2.5 -translate-y-1/2 rounded-full border-2 border-[var(--orbit-fg-3)] bg-[var(--orbit-bg)]",
        side === "in" ? "-left-[5px]" : "-right-[5px]",
      )}
    />
  );
}

function NodeFrame({ nodeId, position, selected, draggable, label, title, handlers, hasIn, children }: FrameProps) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-pressed={selected}
      title={title}
      data-node-id={nodeId}
      data-x={position.x}
      data-y={position.y}
      {...handlers}
      style={{ transform: `translate(${position.x}px, ${position.y}px)`, width: NODE_W, height: NODE_H }}
      className={cn(
        RAISED_CARD_CLASS_NAME,
        "absolute left-0 top-0 flex touch-none select-none flex-col justify-between px-3 py-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        draggable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
        selected ? "ring-1 ring-ring" : "hover:bg-card",
      )}
    >
      {hasIn ? <Port side="in" /> : null}
      <Port side="out" />
      {children}
    </div>
  );
}

const TRIGGER_ICON = { schedule: Clock, event: Zap, manual: Hand } as const;

export interface TriggerNodeProps {
  readonly trigger: WorkflowTrigger;
  readonly lastRunAt: string | null;
  readonly position: Point;
  readonly selected: boolean;
  readonly draggable: boolean;
  readonly handlers?: NodeHandlers;
}

export function TriggerNode({ trigger, lastRunAt, position, selected, draggable, handlers }: TriggerNodeProps) {
  const Icon = TRIGGER_ICON[trigger.kind];
  const words = triggerWords(trigger);
  const lastRun = `Last run ${formatRunTime(lastRunAt)}`;
  return (
    <NodeFrame
      nodeId="trigger"
      position={position}
      selected={selected}
      draggable={draggable}
      hasIn={false}
      label={`Trigger. ${words.text} ${words.mono ?? ""}. ${lastRun}`}
      title={`${words.text} ${words.mono ?? ""}`.trim()}
      {...(handlers ? { handlers } : {})}
    >
      <div className="flex items-center gap-2 text-[length:var(--orbit-text-caption)] font-medium text-[var(--orbit-fg-2)]">
        <Icon aria-hidden="true" className="size-4 text-[var(--orbit-fg-2)]" />
        Trigger
      </div>
      <p className="truncate text-[length:var(--orbit-text-reading)] font-medium leading-5">
        {words.text}
        {words.mono ? (
          <span className="ml-1.5 font-[family-name:var(--orbit-font-mono)] text-[length:var(--orbit-text-body)] font-normal text-[var(--orbit-fg-2)]">
            {words.mono}
          </span>
        ) : null}
      </p>
      <p className="truncate text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">{lastRun}</p>
    </NodeFrame>
  );
}

export interface StepNodeProps {
  /** 1-based number shown in the badge. */
  readonly number: number;
  readonly step: WorkflowStep;
  readonly agentName: string;
  readonly position: Point;
  readonly selected: boolean;
  readonly draggable: boolean;
  readonly runState?: NodeRunState;
  readonly handlers?: NodeHandlers;
}

export function StepNode({ number, step, agentName, position, selected, draggable, runState = "waiting", handlers }: StepNodeProps) {
  return (
    <NodeFrame
      nodeId={step.id}
      position={position}
      selected={selected}
      draggable={draggable}
      hasIn
      label={`Step ${number}, ${agentName}. ${step.prompt}`}
      title={step.prompt}
      {...(handlers ? { handlers } : {})}
    >
      <div className="flex items-center gap-2">
        <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-[var(--orbit-live-soft)] text-[length:var(--orbit-text-caption)] font-semibold text-[var(--orbit-live)] tabular-nums">
          {number}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium text-ui text-[var(--orbit-fg)]">
          {agentName}
        </span>
        {runState === "waiting" ? null : (
          <StatusDot tone={RUN_TONE[runState]} label={RUN_WORD[runState]} className="shrink-0" />
        )}
      </div>
      <p className="line-clamp-2 text-[length:var(--orbit-text-body)] leading-[18px] text-[var(--orbit-fg-2)]">
        {step.prompt === "" ? "No task yet." : step.prompt}
      </p>
    </NodeFrame>
  );
}

export interface AddNodeProps {
  readonly first?: boolean;
  readonly position: Point;
  readonly onAdd?: () => void;
}

/** The "+" after the last step. */
export function AddNode({ first, position, onAdd }: AddNodeProps) {
  return (
    <button
      type="button"
      aria-label={first ? "Add first step" : "Add step"}
      title="Add step"
      data-node-id="add"
      onPointerDown={(event) => event.stopPropagation()}
      {...(onAdd ? { onClick: onAdd } : {})}
      style={{ transform: `translate(${position.x}px, ${position.y}px)`, width: ADD_SIZE, height: ADD_SIZE }}
      className="absolute left-0 top-0 inline-flex cursor-pointer items-center justify-center rounded-full border border-dashed border-[var(--orbit-border-hover)] bg-[var(--orbit-card-bg)] text-[var(--orbit-fg-2)] shadow-[var(--orbit-shadow-sm)] outline-none transition-[border-color,color,box-shadow,background-color] duration-150 hover:border-[var(--orbit-fg)] hover:bg-[var(--orbit-card-bg-hover)] hover:text-[var(--orbit-fg)] hover:shadow-[var(--orbit-shadow-card)] focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)]"
    >
      <Plus aria-hidden="true" className="size-5" />
      {first && <span className="absolute top-full mt-2 whitespace-nowrap text-sm font-medium">Add first step</span>}
    </button>
  );
}
