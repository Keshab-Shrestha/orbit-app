import type { ThreadStructure } from "@orbit/client-runtime/state/models";
import type { MessageId } from "@orbit/contracts";
import * as DateTime from "effect/DateTime";

export function replyActivity(projection: Pick<ThreadStructure, "runs" | "turnItems">) {
  const byRun = new Map<string, string[]>();
  for (const item of projection.turnItems ?? []) {
    if (!item.runId) continue;
    const tool = item.type === "dynamic_tool" ? item.toolName ?? "Tool"
      : item.type === "command_execution" ? "Command"
      : item.type === "web_search" ? "Web search"
      : item.type === "file_search" ? "File search"
      : item.type === "file_change" ? "File change" : null;
    if (!tool) continue;
    const tools = byRun.get(item.runId) ?? [];
    tools.push(tool);
    byRun.set(item.runId, tools);
  }
  const replies = new Map<MessageId, {tools: string[]; seconds: number | null}>();
  for (const run of projection.runs ?? []) {
    if (!run.userMessageId) continue;
    const start = run.startedAt ?? run.requestedAt;
    const seconds = start && run.completedAt
      ? Math.max(0, Math.round((DateTime.toEpochMillis(run.completedAt) - DateTime.toEpochMillis(start)) / 1000))
      : null;
    replies.set(run.userMessageId, {tools:byRun.get(run.id) ?? [], seconds});
  }
  return replies;
}
