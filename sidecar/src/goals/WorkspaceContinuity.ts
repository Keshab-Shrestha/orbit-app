import { workspaceStamp } from "./ProjectFiles.ts";
import type { Goal, GoalPortion } from "@orbit/contracts";
import { workspaceHold } from "../background/MacResources.ts";
import { fingerprints, recorded } from "./ProjectAudit.ts";

export { workspaceStamp };

export type Checkpoint = { workspace: string; values: readonly string[] };
export async function checkpoint(
  root: string,
  outputs: readonly string[],
): Promise<Checkpoint | undefined> {
  if (!outputs.length || (await workspaceHold(root))) return;
  const workspace = await workspaceStamp(root);
  if (!workspace) return;
  const values = await fingerprints(root, outputs);
  if (workspace === (await workspaceStamp(root))) return { workspace, values };
}

export function changedOutputs(goal: Goal, part: GoalPortion, current: Checkpoint) {
  const before = part.execution?.baseline;
  const moved = !!part.execution?.workspace && part.execution.workspace !== current.workspace;
  return (part.outputs ?? []).filter((name, i) => {
    const now = current.values[i];
    if (moved || !now || now === "unknown") return true;
    if (!before || before[i] === now) return false;
    const previous = (part.dependsOn ?? [])
      .map((n) => goal.portions[n])
      .findLast((p) => p?.outputs?.includes(name) && p.dispatchState === "completed");
    return (
      !recorded(now) ||
      previous?.execution?.workspace !== current.workspace ||
      previous.execution.fingerprints?.[previous.outputs!.indexOf(name)] !== now
    );
  });
}

export function holdForReview(
  part: GoalPortion,
  current: Checkpoint,
  paths: readonly string[],
): GoalPortion {
  const valid =
    !current.values.includes("unknown") &&
    (!part.execution?.workspace || part.execution.workspace === current.workspace);
  return {
    ...part,
    dispatchState: "needs_attention",
    notified: false,
    queueReason: undefined,
    checkAfter: undefined,
    dispatchError:
      "Workspace conflict · " +
      paths.slice(0, 5).join(", ") +
      (paths.length > 5 ? " and " + (paths.length - 5) + " more" : ""),
    execution: {
      ...part.execution,
      workspace: part.execution?.workspace ?? current.workspace,
      pendingFiles: valid ? current.values : undefined,
      decision: valid
        ? "Compare the changed files before allowing this assignment to start."
        : "The original workspace or an output cannot be verified. Restore access and review the assignment.",
    },
  };
}

export function acceptCheckpoint(
  part: GoalPortion,
  current: Checkpoint | undefined,
): GoalPortion | null {
  const state = part.execution;
  if (
    !current ||
    !state?.pendingFiles?.length ||
    !state.audit ||
    state.started ||
    state.paused ||
    part.lastRunId ||
    part.dispatchState !== "needs_attention" ||
    !part.approved ||
    current.workspace !== state.workspace ||
    current.values.length !== part.outputs?.length ||
    state.pendingFiles.length !== current.values.length ||
    current.values.some((v, i) => v === "unknown" || v !== state.pendingFiles?.[i])
  )
    return null;
  return {
    ...part,
    dispatchState: "queued",
    dispatchError: undefined,
    notified: false,
    execution: {
      ...state,
      baseline: current.values,
      sources: undefined,
      pendingFiles: undefined,
      decision: undefined,
      acceptedChanges: (part.outputs ?? []).filter(
        (_, i) => current.values[i] !== state.baseline?.[i],
      ),
    },
  };
}

export function recoveryConflict(
  part: GoalPortion,
  values: readonly string[],
  files: readonly string[],
) {
  return (part.outputs ?? []).filter((name, i) => {
    const prior = part.execution?.baseline?.[i];
    return (
      !values[i] ||
      values[i] === "unknown" ||
      (prior !== undefined && prior !== values[i] && !files.includes(name))
    );
  });
}
