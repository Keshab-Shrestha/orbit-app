import type { EnvironmentId, Goal, TaskRun, ThreadId } from "@orbit/contracts";
import { useMemo } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { goalForThread, starterGoal } from "./agentsPanelModel";
import { useGoalRoomItems } from "./useGoalRoomItems";
import { useGoals } from "./useGoals";

// ADR-180 (P1a). The goal of an open chat: the goal that the chat belongs to, or the goal that the chat started.

/** The id of a manager chat that has not started yet (`PENDING_THREAD` in the sidecar). It holds no items. */
const PENDING_THREAD = "pending";

export interface GoalOfChat {
  readonly goals: ReadonlyArray<Goal>;
  readonly runs: ReadonlyArray<TaskRun> | undefined;
  readonly runsError: string | null;
  /** Null when the chat has no goal. */
  readonly goal: Goal | null;
}

export function useGoalOfChat(environmentId: EnvironmentId, threadId: ThreadId): GoalOfChat {
  const { goals } = useGoals(environmentId);
  const runsQuery = useEnvironmentQuery(serverEnvironment.taskRuns({ environmentId, input: {} }));
  const runs = runsQuery.data?.runs;
  const managerIds = useMemo(
    () => goals.filter(goal => !goal.starterThreadId).map((goal) => goal.managerThreadId).filter((id) => id !== PENDING_THREAD) as ReadonlyArray<ThreadId>,
    [goals],
  );
  const managerItems = useGoalRoomItems(environmentId, managerIds);
  const goal = useMemo(() => {
    const own = goalForThread(goals, runs ?? [], threadId);
    if (own !== null) return own;
    const started = goals.find(goal => goal.starterThreadId === threadId);
    if (started) return started;
    return starterGoal(goals, new Map(managerIds.map((id, index) => [id, managerItems[index] ?? []])), threadId);
  }, [goals, runs, threadId, managerIds, managerItems]);
  return { goals, runs, runsError: runsQuery.error, goal };
}
