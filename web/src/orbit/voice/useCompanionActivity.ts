import { useEffect, useState } from "react";
import type { EnvironmentId, ThreadId } from "@orbit/contracts";
import * as Atom from "effect/reactivity/Atom";
import { scopeThreadRef } from "@orbit/client-runtime/environment";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadShells, environmentThreadDetails } from "../../state/threads";
import { environmentShell } from "../../state/shell";
import { activitySnapshot, activityTracker, type Activity } from "./companionActivity";

// Read the existing projections only. No chat text or identifiers go to the desktop helper.
// A streaming text delta must not force a fresh scan of the entire library.
const reasoningRun = Atom.family((env: EnvironmentId) =>
  Atom.family((thread: ThreadId) =>
    Atom.make((get) => {
      const items = get(
        environmentThreadDetails.timelineVisibleTurnItemsAtom(scopeThreadRef(env, thread)),
      );
      const last = items.findLast((row) => row.sourceThreadId === thread && row.item.runId != null);
      return last?.item.type === "reasoning" && last.item.streaming ? last.item.runId : null;
    }).pipe(Atom.setIdleTTL(0)),
  ),
);
const live = Atom.family((id: EnvironmentId) =>
  Atom.make((get) => get(environmentShell.stateValueAtom(id)).status === "live"),
);

const activityAtom = Atom.make((get) => {
  const threads = get(environmentThreadShells.quietThreadShellsAtom).filter((t) =>
    get(live(t.environmentId)),
  );
  return activitySnapshot(threads, (thread) => {
    const run = thread.runtime?.activeRunId ?? thread.latestRun?.runId;
    if (!run) return false;
    return get(reasoningRun(thread.environmentId)(thread.id)) === run;
  });
});

export function useCompanionActivity(enabled: boolean) {
  const [activity, setActivity] = useState<Activity>("idle");
  useEffect(() => {
    if (!enabled) return;
    const tracker = activityTracker(setActivity);
    const stop = appAtomRegistry.subscribe(activityAtom, tracker.observe, { immediate: true });
    return () => {
      stop();
      tracker.clear();
    };
  }, [enabled]);
  return enabled ? activity : "idle";
}
