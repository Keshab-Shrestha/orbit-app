import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@orbit/client-runtime/environment";
import type { EnvironmentId, Goal, TaskRun, ThreadId } from "@orbit/contracts";
import { type DeliveryReport, type PortionFacts, deliveryReport, stateOfStatus } from "@orbit/shared/projectDelivery";
import { type EvidenceItem, requiredChecks, taskEvidenceItems } from "@orbit/shared/runEvidence";
import * as Atom from "effect/reactivity/Atom";
import { useMemo } from "react";

import { useAllEnvironmentShellsBootstrapped, useThreadShells } from "../../state/entities";
import { environmentThreadDetails } from "../../state/threads";
import { RESERVED_PORTION } from "./goalModel";
import { useRunThreadFallback } from "./useTaskRunViews";

// ADR-181 (S7). The delivery report of a goal, in the window. It reads what the app already holds (the parts of the goal, the task runs, the status of each
// run chat and its turn items) and uses the shared rule of the sidecar, so the window and the tool `project_team delivery` give the same verdict and labels.

interface DeliveryChat {
  readonly status: "empty" | "cached" | "synchronizing" | "live" | "deleted";
  readonly error: string | null;
  readonly items: ReadonlyArray<EvidenceItem>;
}

export type GoalDelivery = { readonly status: "loading" | "error" } |
  { readonly status: "ready"; readonly report: DeliveryReport };

const EMPTY_ATOM = Atom.make<ReadonlyArray<DeliveryChat>>([]);

/** Load the chats alongside their evidence, so an empty evidence list is meaningful. */
function useDeliveryChats(environmentId: EnvironmentId, threadIds: ReadonlyArray<ThreadId>): ReadonlyArray<DeliveryChat> {
  const key = JSON.stringify(threadIds);
  const atom = useMemo(
    () => {
      const ids = JSON.parse(key) as ThreadId[];
      return ids.length === 0
        ? EMPTY_ATOM
        : Atom.make((get): ReadonlyArray<DeliveryChat> =>
            ids.map((threadId) => {
              const ref = scopeThreadRef(environmentId, threadId);
              return {
                status: get(environmentThreadDetails.statusAtom(ref)),
                error: get(environmentThreadDetails.errorAtom(ref)),
                items: get(environmentThreadDetails.visibleTurnItemsAtom(ref)),
              };
            }),
          );
    },
    [environmentId, key],
  );
  return useAtomValue(atom);
}

/** The report for an approved goal, or null when the goal has no approved split to deliver. */
export function useGoalDelivery(
  environmentId: EnvironmentId,
  goal: Goal | null,
  runs: ReadonlyArray<TaskRun> | undefined,
  runsError: string | null,
): GoalDelivery | null {
  const approved = goal !== null && (goal.status === "approved" || (goal.status === "proposed" && goal.portions.some((p) => p.approved))) && goal.portions.length > 0;
  const portions = approved ? goal.portions : [];
  const runOf = (portion: Goal["portions"][number]): TaskRun | undefined =>
    portion.startedTaskId === null || portion.startedTaskId === RESERVED_PORTION ? undefined : runs?.find((link) => link.taskId === portion.startedTaskId);
  const threadIds = portions.flatMap((portion) => {
    const run = runOf(portion);
    return run === undefined ? [] : [run.threadId as ThreadId];
  });
  const chats = useDeliveryChats(environmentId, threadIds);
  const shells = useThreadShells(approved);
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const shellById = new Map(shells.filter((shell) => shell.environmentId === environmentId).map((shell) => [shell.id, shell]));
  useRunThreadFallback(environmentId, bootstrapped, threadIds.filter((id) => !shellById.has(id)), new Set(threadIds));

  if (!approved) return null;
  if (runsError !== null || chats.some((chat) => chat.error !== null || chat.status === "deleted")) return { status: "error" };
  if (runs === undefined || threadIds.some((id, index) => !shellById.has(id) || chats[index]?.status !== "live")) {
    return { status: "loading" };
  }

  const facts = portions.map((portion): PortionFacts => {
    const base = { agentName: portion.agentName, title: portion.title };
    const run = runOf(portion);
    const threadId = run?.threadId;
    const shell = threadId === undefined ? undefined : shellById.get(threadId);
    if (shell === undefined || threadId === undefined || !run) return { ...base, state: "not_started", items: [] };
    const active=!run.history || run.history.runtimeId===shell.source.latestRunId;
    const state = stateOfStatus(run.history?.status ?? shell.source.status, active && (shell.hasPendingApprovals || shell.hasPendingUserInput));
    const entries = chats[threadIds.indexOf(threadId)]?.items ?? [];
    const ids=run.history?.runtimeIds;
    const items = ids ? entries.filter(e=>e.item.runId && ids.includes(e.item.runId as typeof ids[number])) : taskEvidenceItems(entries, run, runs);
    const required=run.skillContext?.requiredChecks ?? requiredChecks(portion.instructions,...(portion.criteria??[]));
    return { ...base, state, required, approval:active && shell.hasPendingApprovals, items: state === "done" || state === "failed" ? items : [] };
  });
  return { status: "ready", report: deliveryReport(facts) };
}
