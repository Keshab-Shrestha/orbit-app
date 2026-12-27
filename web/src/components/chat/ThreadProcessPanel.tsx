import { AlertCircleIcon, BrainIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, LoaderCircleIcon, TerminalIcon, Workflow, WrenchIcon } from "lucide-react";
import type {
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
  ThreadId,
} from "@orbit/contracts";
import type { ThreadStructure } from "@orbit/client-runtime/state/shell";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import {
  Timeline,
  TimelineConnector,
  TimelineDescription,
  TimelineItem,
  TimelineMarker,
  TimelineTitle,
} from "@ui-sdk/react/timeline";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { deriveTimelineEntriesFromVisibleTurnItems, type WorkLogEntry } from "../../session-logic";
import { useQuietThreadProjection, useThreadVisibleTurnItems } from "../../state/entities";
import { deriveThreadPendingBackgroundTasks } from "../ChatView.logic";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

const MAX_VISIBLE_STEPS = 12;
const DETAIL_PREVIEW_LIMIT = 140;
const LIVE_RUN_STATUSES = new Set(["queued", "preparing", "starting", "running"]);

export interface ThreadProcessBackgroundTask {
  readonly taskId: string;
  readonly label: string;
  readonly statusLabel: string;
}

export interface ThreadProcessSnapshot {
  readonly isLive: boolean;
  readonly runStatus: string | null;
  readonly steps: ReadonlyArray<WorkLogEntry>;
  readonly backgroundTasks: ReadonlyArray<ThreadProcessBackgroundTask>;
}

/**
 * Derive the latest turn's thinking, tool execution, and pending background tasks
 * for the right-hand thread details panel.
 */
export function deriveThreadProcessSnapshot(input: {
  readonly projection: ThreadStructure | null;
  readonly visibleTurnItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
}): ThreadProcessSnapshot {
  const { projection, visibleTurnItems } = input;
  const liveRun = projection?.runs.find((run) => LIVE_RUN_STATUSES.has(run.status)) ?? null;
  const targetRun = liveRun ?? projection?.runs.at(-1) ?? null;

  const scopedItems =
    targetRun !== null
      ? visibleTurnItems.filter((row) => row.item.runId === targetRun.id)
      : visibleTurnItems;

  const entries = deriveTimelineEntriesFromVisibleTurnItems({
    optimisticMessages: [],
    visibleTurnItems: scopedItems,
    ...(projection
      ? {
          attempts: projection.attempts,
          nodes: projection.nodes,
          plans: projection.plans,
        }
      : {}),
  });

  const steps = entries
    .flatMap((entry) => (entry.kind === "work" ? [entry.entry] : []))
    .slice(-MAX_VISIBLE_STEPS);

  const backgroundTasks: ThreadProcessBackgroundTask[] = deriveThreadPendingBackgroundTasks(
    projection,
  ).map((task) => ({
    taskId: task.taskId,
    label: task.description ?? task.command ?? task.kind ?? "Background process",
    statusLabel: task.awaited ? "Waiting" : "Running",
  }));

  const hasRunningStep = steps.some((step) => step.toolLifecycleStatus === "inProgress");

  return {
    isLive: liveRun !== null || backgroundTasks.length > 0 || hasRunningStep,
    runStatus: targetRun?.status ?? null,
    steps,
    backgroundTasks,
  };
}

interface ThreadProcessPanelProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/** Live thinking, tool execution, and background process timeline shown below project scripts. */
export function ThreadProcessPanel(props: ThreadProcessPanelProps) {
  return <ThreadProcessView key={`${props.environmentId}:${props.threadId}`} {...props} />;
}

function ThreadProcessView(props: ThreadProcessPanelProps) {
  const ref = { environmentId: props.environmentId, threadId: props.threadId };
  const projection = useQuietThreadProjection(ref)?.projection ?? null;
  const visibleTurnItems = useThreadVisibleTurnItems(ref);
  const snapshot = deriveThreadProcessSnapshot({ projection, visibleTurnItems });

  if (!snapshot.isLive) return null;
  const statusText = "Live";

  return (
    <ThreadDetailsSection
      headingId="thread-details-process-heading"
      title="Thinking & process" icon={Workflow}
      actions={
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium",
            snapshot.isLive
              ? "bg-sky-500/15 text-sky-400"
              : snapshot.runStatus === "failed"
                ? "bg-destructive/15 text-destructive"
                : "bg-muted text-muted-foreground",
          )}
        >
          {snapshot.isLive ? (
            <span className="size-1.5 rounded-full bg-sky-400 animate-pulse" aria-hidden />
          ) : null}
          {statusText}
        </span>
      }
    >
      <Collapsible defaultOpen className="px-1">
        <CollapsibleTrigger className="flex w-full items-center justify-between rounded-md px-1.5 py-1 text-left text-2xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground">
          <span className="truncate font-medium">
            Streaming activity
          </span>
          <ChevronDownIcon className="size-3.5 shrink-0 transition-transform [[aria-expanded=false]_&]:-rotate-90" />
        </CollapsibleTrigger>

        <CollapsiblePanel className="mt-1.5 space-y-2">
          <Timeline
            aria-label="Thinking and process steps"
            className="flex flex-col gap-0 pl-1"
          >
            {snapshot.backgroundTasks.map((task, idx) => {
              const hasMoreAfter = idx < snapshot.backgroundTasks.length - 1 || snapshot.steps.length > 0;
              return (
                <TimelineItem
                  key={`bg:${task.taskId}`}
                  aria-current="step"
                  className="relative flex gap-2.5 pb-2.5 last:pb-0"
                >
                  <div className="relative flex flex-col items-center">
                    <TimelineMarker className="flex size-5 shrink-0 items-center justify-center rounded-full border border-sky-500/40 bg-sky-500/15 text-sky-400">
                      <LoaderCircleIcon className="size-3 animate-spin" aria-hidden />
                    </TimelineMarker>
                    {hasMoreAfter ? (
                      <TimelineConnector className="mt-1 w-px flex-1 bg-border/70" />
                    ) : null}
                  </div>
                  <div className="min-w-0 flex-1 pt-0.5">
                    <TimelineTitle className="truncate text-xs font-medium text-foreground">
                      {task.label}
                    </TimelineTitle>
                    <TimelineDescription className="text-2xs text-sky-400">
                      {task.statusLabel}
                    </TimelineDescription>
                  </div>
                </TimelineItem>
              );
            })}

            {snapshot.steps.map((step, idx) => {
              const hasMoreAfter = idx < snapshot.steps.length - 1;
              return (
                <ProcessStepRow
                  key={step.id}
                  step={step}
                  hasMoreAfter={hasMoreAfter}
                />
              );
            })}

            {snapshot.steps.length === 0 &&
            snapshot.backgroundTasks.length === 0 &&
            snapshot.isLive ? (
              <TimelineItem
                aria-current="step"
                className="relative flex gap-2.5"
              >
                <div className="relative flex flex-col items-center">
                  <TimelineMarker className="flex size-5 shrink-0 items-center justify-center rounded-full border border-sky-500/40 bg-sky-500/15 text-sky-400">
                    <LoaderCircleIcon className="size-3 animate-spin" aria-hidden />
                  </TimelineMarker>
                </div>
                <div className="min-w-0 flex-1 pt-0.5">
                  <TimelineTitle className="text-xs font-medium text-foreground">
                    Thinking...
                  </TimelineTitle>
                  <TimelineDescription className="text-2xs text-muted-foreground">
                    Waiting for model or tool output
                  </TimelineDescription>
                </div>
              </TimelineItem>
            ) : null}
          </Timeline>
        </CollapsiblePanel>
      </Collapsible>
    </ThreadDetailsSection>
  );
}

function ProcessStepRow({
  step,
  hasMoreAfter,
}: {
  readonly step: WorkLogEntry;
  readonly hasMoreAfter: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const isRunning = step.toolLifecycleStatus === "inProgress";
  const isFailed = step.toolLifecycleStatus === "failed" || step.tone === "error";
  const isThinking = step.tone === "thinking" || step.itemType === "reasoning";
  const rawDescription = (step.command ?? step.detail ?? "").trim();
  const isLong =
    rawDescription.length > DETAIL_PREVIEW_LIMIT || rawDescription.includes("\n");

  return (
    <TimelineItem
      aria-current={isRunning ? "step" : undefined}
      className="relative flex gap-2.5 pb-2.5 last:pb-0"
    >
      <div className="relative flex flex-col items-center">
        <TimelineMarker
          className={cn(
            "flex size-5 shrink-0 items-center justify-center rounded-full border",
            isRunning
              ? "border-sky-500/40 bg-sky-500/15 text-sky-400"
              : isFailed
                ? "border-destructive/40 bg-destructive/15 text-destructive"
                : isThinking
                  ? "border-violet-500/35 bg-violet-500/10 text-violet-400"
                  : "border-emerald-500/35 bg-emerald-500/10 text-emerald-400",
          )}
        >
          {isRunning ? (
            <LoaderCircleIcon className="size-3 animate-spin" aria-hidden />
          ) : isFailed ? (
            <AlertCircleIcon className="size-3" aria-hidden />
          ) : isThinking ? (
            <BrainIcon className="size-3" aria-hidden />
          ) : step.itemType === "command_execution" ? (
            <TerminalIcon className="size-3" aria-hidden />
          ) : step.tone === "tool" ? (
            <WrenchIcon className="size-3" aria-hidden />
          ) : (
            <CheckIcon className="size-3" aria-hidden />
          )}
        </TimelineMarker>
        {hasMoreAfter ? (
          <TimelineConnector className="mt-1 w-px flex-1 bg-border/70" />
        ) : null}
      </div>

      <div className="min-w-0 flex-1 pt-0.5">
        <TimelineTitle className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <span className="truncate">{step.label}</span>
          {isRunning ? (
            <span className="shrink-0 text-[10px] font-normal text-sky-400">running</span>
          ) : null}
        </TimelineTitle>

        {rawDescription.length > 0 ? (
          <TimelineDescription className="mt-0.5 text-2xs text-muted-foreground">
            {!isLong && !expanded ? (
              <button
                type="button"
                className="flex items-center gap-1 text-left transition-colors hover:text-foreground"
                onClick={() => setExpanded(true)}
              >
                <ChevronRightIcon className="size-3 shrink-0" />
                <span>Details</span>
              </button>
            ) : !isLong ? (
              <button
                type="button"
                className="block break-words text-left"
                onClick={() => setExpanded(false)}
              >
                {rawDescription}
              </button>
            ) : (
              <Collapsible open={expanded} onOpenChange={setExpanded}>
                <CollapsibleTrigger className="flex w-full items-start gap-1 text-left transition-colors hover:text-foreground">
                  <ChevronRightIcon
                    className={cn(
                      "mt-0.5 size-3 shrink-0 transition-transform",
                      expanded && "rotate-90",
                    )}
                  />
                  <span className={cn("min-w-0", expanded && "hidden")}>Details</span>
                  <span className={cn("min-w-0 font-medium", !expanded && "hidden")}>
                    Hide details
                  </span>
                </CollapsibleTrigger>
                <CollapsiblePanel className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded border border-border/60 bg-background/60 p-1.5 font-mono text-[11px] text-foreground/90">
                  {rawDescription}
                </CollapsiblePanel>
              </Collapsible>
            )}
          </TimelineDescription>
        ) : null}
      </div>
    </TimelineItem>
  );
}
