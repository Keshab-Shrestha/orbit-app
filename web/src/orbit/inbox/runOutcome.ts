import type { ThreadCheckpointSummary } from "@orbit/client-runtime/state/thread-checkpoints";

import { changedFiles } from "../helpers/TaskRunChanges";

// ADR-148. The result and the changed files of one run, from the loaded thread of its chat.

export interface RunOutcomeFile {
  readonly path: string;
  readonly additions?: number;
  readonly deletions?: number;
}

/** The part of a visible turn item that this file reads. */
export interface RunOutcomeItem {
  readonly item: { readonly type: string };
}

/** The text of the last assistant message that has text. Tool, system and user items do not count. */
export function lastAssistantText(items: ReadonlyArray<RunOutcomeItem>): string | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]!.item as { type: string; text?: string; phase?: string };
    if (item.type === "assistant_message" && item.phase !== "commentary" && item.text && item.text.trim() !== "") return item.text;
  }
  return null;
}

export function outcomeFiles(summaries: ReadonlyArray<ThreadCheckpointSummary>): ReadonlyArray<RunOutcomeFile> {
  return changedFiles(summaries).map(({ path, additions, deletions }) => ({ path, additions, deletions }));
}
