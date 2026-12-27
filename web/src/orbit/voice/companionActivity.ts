import type { EnvironmentThreadShell } from "@orbit/client-runtime/state/models";
import {
  backgroundWorkHoldsCompletion,
  monitorHoldsWakeCompletion,
} from "@orbit/shared/orchestrationV2PendingBackgroundWork";

export type Activity = "idle" | "thinking" | "working" | "approval" | "input" | "completed";

export function activitySnapshot(
  threads: readonly EnvironmentThreadShell[],
  reasoning: (thread: EnvironmentThreadShell) => boolean,
) {
  const active = new Set<string>();
  const done = new Set<string>();
  let approval = false,
    input = false,
    thinking = false,
    working = false;
  for (const thread of threads) {
    if (thread.deletedAt || thread.archivedAt) continue;
    const run = thread.latestRun;
    const key = JSON.stringify([thread.environmentId, thread.id, run?.runId]);
    const status = thread.runtime?.status;
    const requested = thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval";
    const question = thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input";
    approval ||= requested;
    input ||= question;
    const background = backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks);
    const running = status === "running" || status === "preparing" || status === "starting";
    if (run && !thread.source.latestRunStopRequested) {
      if (
        run.status === "completed" &&
        !running &&
        !background &&
        !requested &&
        !question &&
        !monitorHoldsWakeCompletion(thread.source)
      ) {
        done.add(key);
      } else if (
        ["running", "preparing", "starting", "waiting"].includes(run.status) ||
        (background && run.status === "completed")
      ) {
        active.add(key);
      }
    }
    if (requested || question) continue;
    if (background) working = true;
    if (!running || thread.blockedOnThreadWait) continue;
    if (status === "running" && !run?.turnEnded && !run?.providerStartingLabel && reasoning(thread))
      thinking = true;
    else working = true;
  }
  const activity: Activity = approval
    ? "approval"
    : input
      ? "input"
      : thinking
        ? "thinking"
        : working
          ? "working"
          : "idle";
  return { active, done, activity };
}

// Keep only the previous live runs, so startup, reconnects and history changes never replay successes.
export function activityTracker(publish: (activity: Activity) => void) {
  let previous = new Set<string>();
  let current: Activity = "idle";
  let timer: ReturnType<typeof setTimeout> | undefined;
  function clear() {
    clearTimeout(timer);
    timer = undefined;
  }
  return {
    observe(snapshot: ReturnType<typeof activitySnapshot>) {
      const completed = Array.from(previous).some((id) => snapshot.done.has(id));
      previous = snapshot.active;
      current = snapshot.activity;
      if (current === "approval" || current === "input") clear();
      else if (completed) {
        clear();
        timer = setTimeout(() => {
          timer = undefined;
          publish(current);
        }, 3500);
      }
      publish(timer !== undefined ? "completed" : current);
    },
    clear,
  };
}
