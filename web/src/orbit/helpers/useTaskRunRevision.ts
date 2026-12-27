import { isAtomCommandInterrupted, squashAtomCommandFailure } from "@orbit/client-runtime/state/runtime";
import { MessageId, TrimmedNonEmptyString, type EnvironmentId, type RunId, type TaskRun } from "@orbit/contracts";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

export function useTaskRunRevision(environmentId: EnvironmentId, run: TaskRun | null, taskTitle: string, refresh: () => void) {
  const [revisionOf, setRevisionOf] = useState<string | null>(null);
  const sendRevision = useAtomCommand(serverEnvironment.requestTaskRunChanges, { reportFailure: false });

  async function requestChanges(feedback: string, checkout: string, branch: string | null, requestId: string, recoverFromRunId?: RunId, returnResultRunId?: RunId, verifiedActionsForRunId?: RunId) {
    if (!run) throw new Error("This run is no longer available.");
    const result = await sendRevision({
      environmentId,
      input: {
        runId: run.id,
        requestId: MessageId.make(requestId),
        checkout: TrimmedNonEmptyString.make(checkout),
        branch: branch === null ? null : TrimmedNonEmptyString.make(branch),
        taskTitle: TrimmedNonEmptyString.make(taskTitle),
        feedback: TrimmedNonEmptyString.make(feedback),
        ...(verifiedActionsForRunId ? {verifiedActionsForRunId} : {}),
        ...(returnResultRunId ? {returnResultRunId} : {}),
        ...(recoverFromRunId === undefined ? {} : { recoverFromRunId }),
      },
    });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) throw new Error("The request was interrupted. Try sending your feedback again.");
      throw squashAtomCommandFailure(result);
    }
    setRevisionOf(run.id);
    refresh();
  }

  return {
    revisionPending: run !== null && run.id === revisionOf,
    requestChanges,
  };
}
