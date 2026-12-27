import { scopeThreadRef } from "@orbit/client-runtime/environment";
import { isAtomCommandInterrupted, squashAtomCommandFailure } from "@orbit/client-runtime/state/runtime";
import type { ThreadCheckpointSummary } from "@orbit/client-runtime/state/thread-checkpoints";
import { CommandId, type EnvironmentId, type ThreadId } from "@orbit/contracts";
import { useState } from "react";

import { randomUUID } from "~/lib/utils";

import { useThreadCheckpointSummaries } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { KeyValue, Mono } from "../ui";
import { ConfirmButton } from "../knowledge/controls";
import { ErrorLine } from "./controls";

// ADR-087. The files that the latest run of a task changed, from the checkpoints of its chat thread. "Undo" puts the files back as they were
// before the run. The chat thread goes back to before the run as well: that is how the checkpoints work.

export interface RunChange {
  readonly path: string;
  readonly kind: string;
  readonly additions: number;
  readonly deletions: number;
}

/** Every changed file of the ready checkpoints, once for each path. A later turn wins. At most 200 files. */
export function changedFiles(summaries: ReadonlyArray<ThreadCheckpointSummary>): ReadonlyArray<RunChange> {
  const byPath = new Map<string, RunChange>();
  for (const summary of summaries) {
    if (summary.status !== "ready") continue;
    for (const file of summary.files) {
      const before = byPath.get(file.path);
      byPath.set(file.path, {
        path: file.path,
        kind: file.kind,
        additions: (before?.additions ?? 0) + file.additions,
        deletions: (before?.deletions ?? 0) + file.deletions,
      });
    }
  }
  return [...byPath.values()].slice(0, 200);
}

export interface TaskRunChangesProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** True while the run works: files still change, so no undo. */
  readonly active: boolean;
}

export function TaskRunChanges({ environmentId, threadId, active }: TaskRunChangesProps) {
  const summaries = useThreadCheckpointSummaries(scopeThreadRef(environmentId, threadId));
  const revert = useOrchestrationCommand(threadEnvironment.revertCheckpoint, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const files = changedFiles(summaries);

  const undo = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const result = await revert({
      environmentId,
      input: { commandId: CommandId.make(randomUUID()), threadId, turnCount: 0, restoreFiles: true },
    });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result as never)) {
      const cause = squashAtomCommandFailure(result as never);
      setProblem(cause instanceof Error ? cause.message : String(cause));
    }
  };

  if (files.length === 0) {
    return active ? null : <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-3)]">This run changed no files.</p>;
  }
  return (
    <div className="flex flex-col gap-2">
      <KeyValue items={[{ key: "Files changed", value: String(files.length) }]} />
      <ul aria-label="Files changed by the run" className="flex flex-col gap-1">
        {files.map((file) => (
          <li key={file.path} className="flex items-center gap-2">
            <Mono className="min-w-0 flex-1 break-all">{file.path}</Mono>
            <Mono>{`+${file.additions} -${file.deletions}`}</Mono>
          </li>
        ))}
      </ul>
      <div>
        <ConfirmButton
          label="Undo this run's changes"
          confirmLabel="Put the files back"
          disabled={active || busy}
          onConfirm={() => void undo()}
        />
      </div>
      <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
        This puts the files back as they were before the run. The chat of the run goes back to before the run too.
      </p>
      <ErrorLine>{problem}</ErrorLine>
    </div>
  );
}
