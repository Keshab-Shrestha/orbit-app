import type { OrchestrationV2TurnItem } from "@orbit/contracts";
import * as DateTime from "effect/DateTime";

/** Show work that actually completed, excluding cancelled steps and nested agents' evidence. */
export function lastRunStep(entries: ReadonlyArray<{
  readonly position: number;
  readonly visibility: string;
  readonly item: OrchestrationV2TurnItem;
}>): string | null {
  let latest: { readonly at: number; readonly position: number; readonly label: string } | undefined;
  for (const { item, position, visibility } of entries) {
    if (visibility !== "local" || item.completedAt === null || item.toolNonExecutionKind !== undefined) continue;
    let label: string | undefined;
    if (item.type === "todo_list") label = item.steps.findLast((step) => step.status === "completed")?.text;
    else if (item.status === "completed") {
      if (item.type === "command_execution" && (item.exitCode ?? 0) === 0 && !item.outputIndicatesFailure) label = item.input;
      else if (item.type === "file_change") label = `Edited ${item.fileName}`;
    }
    if (!label?.trim()) continue;
    const at = DateTime.toEpochMillis(item.completedAt);
    if (!latest || at > latest.at || (at === latest.at && position > latest.position)) {
      latest = { at, position, label: label.replace(/\s+/g, " ").trim().slice(0, 220) };
    }
  }
  return latest?.label ?? null;
}
