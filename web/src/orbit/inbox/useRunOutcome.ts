import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@orbit/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@orbit/contracts";
import { useMemo } from "react";

import { useThreadCheckpointSummaries, useThreadStatus, useThreadVisibleTurnItems } from "../../state/entities";
import { environmentThreadDetails } from "../../state/threads";
import { lastAssistantText, outcomeFiles, type RunOutcomeFile } from "./runOutcome";

export interface RunOutcome {
  readonly status: "loading" | "ready" | "empty" | "error";
  readonly text: string | null;
  readonly files: ReadonlyArray<RunOutcomeFile>;
}

/** The result and the changed files of a run. Reading the atoms loads the thread and keeps it live while the caller is mounted. */
export function useRunOutcome(environmentId: EnvironmentId, threadId: ThreadId): RunOutcome {
  const ref = useMemo(() => scopeThreadRef(environmentId, threadId), [environmentId, threadId]);
  const threadStatus = useThreadStatus(ref);
  const loadError = useAtomValue(environmentThreadDetails.errorAtom(ref));
  const items = useThreadVisibleTurnItems(ref);
  const summaries = useThreadCheckpointSummaries(ref);
  const text = useMemo(() => lastAssistantText(items), [items]);
  const files = useMemo(() => outcomeFiles(summaries), [summaries]);
  if (text === null && files.length === 0) {
    if (loadError !== null || threadStatus === "deleted") return { status: "error", text, files };
    return { status: threadStatus === "empty" || threadStatus === "synchronizing" ? "loading" : "empty", text, files };
  }
  return { status: "ready", text, files };
}
