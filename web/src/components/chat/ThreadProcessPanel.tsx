import type { OrchestrationV2ProjectedTurnItem } from "@orbit/contracts";
import type { ThreadStructure } from "@orbit/client-runtime/state/shell";
import { deriveTimelineEntriesFromVisibleTurnItems, type WorkLogEntry } from "../../session-logic";
import { deriveThreadPendingBackgroundTasks } from "../ChatView.logic";

const MAX_VISIBLE_STEPS = 12;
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
