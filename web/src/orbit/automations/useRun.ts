import { useCallback, useEffect, useRef, useState } from "react";

import type { OrbitApi, Id, RunProgress, RunResult } from "../api";
import type { NodeRunState } from "./nodes";

export interface RunSummary {
  readonly workflowId: Id;
  readonly running: boolean;
  readonly states: Readonly<Record<Id, NodeRunState>>;
  readonly result: RunResult | null;
  readonly error: string | null;
}

/** Applies one progress event to a run. Pure, so tests can check it. */
export function applyProgress(run: RunSummary, progress: RunProgress): RunSummary {
  switch (progress.kind) {
    case "started":
      return { ...run, running: true, states: {}, result: null };
    case "step":
      return { ...run, states: { ...run.states, [progress.stepId]: progress.state } };
    case "finished":
      return { ...run, running: false, result: progress.result };
  }
}

/** One test run at a time. The state belongs to the automation that was started. */
export function useRun(api: OrbitApi, selectedId: Id | null) {
  const [run, setRun] = useState<RunSummary | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const start = useCallback(
    async (workflowId: Id) => {
      const update = (next: (current: RunSummary) => RunSummary) =>
        alive.current && setRun((current) => (current && current.workflowId === workflowId ? next(current) : current));
      setRun({ workflowId, running: true, states: {}, result: null, error: null });
      try {
        await api.workflows.run(workflowId, (progress) => update((current) => applyProgress(current, progress)));
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "The run failed.";
        update((current) => ({ ...current, running: false, error: message }));
      }
    },
    [api],
  );
  const clear = useCallback(() => setRun(null), []);
  const visible = run && run.workflowId === selectedId ? run : null;
  return { run: visible, start, clear };
}
