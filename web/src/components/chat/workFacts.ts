import * as DateTime from "effect/DateTime";
import {
  commandDisplayText,
  commandProgramName,
} from "@orbit/client-runtime/work-log/command-label";
import { summarizeToolGroup, toolGroupAction } from "@orbit/client-runtime/work-log/presentation";
import { formatDuration, workEntryDisplayIndicatesToolFailure, type WorkLogEntry } from "../../session-logic";
import type { WorkEntryIconName } from "./TimelineToolActivityIcon";

/** One step in plain words. Agents read and search through the shell, so the program decides. */
type StepKind = "thought" | "search" | "read" | "edit" | "command" | "other" | "update";

const SEARCH = new Set(["rg", "grep", "ag", "ack", "find", "fd", "ls", "tree"]);
const READ = new Set(["cat", "head", "tail", "nl", "less", "bat"]);
const LONGEST_COMMAND = 32;

function computeKind(entry: WorkLogEntry): StepKind {
  if (entry.itemType === "reasoning") return "thought";
  const action = toolGroupAction(entry);
  if (action === "code-search") return "search";
  if (action === "command" && entry.command) {
    const program = commandProgramName(entry.command);
    if (program && SEARCH.has(program)) return "search";
    if (program && (READ.has(program) || (program === "sed" && /\bsed -n\b/.test(entry.command))))
      return "read";
  }
  return action === "read" || action === "edit" || action === "command" || action === "update"
    ? action
    : "other";
}

const kinds = new WeakMap<WorkLogEntry, StepKind>();
function stepKind(entry: WorkLogEntry): StepKind {
  const known = kinds.get(entry);
  if (known) return known;
  const kind = computeKind(entry);
  kinds.set(entry, kind);
  return kind;
}

const TOOL_STEPS: ReadonlySet<WorkLogEntry["itemType"]> = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
]);
export const isToolStep = (entry: WorkLogEntry) => TOOL_STEPS.has(entry.itemType);

/** A search that finds nothing exits with 1. That is an answer, not a failure. */
export function stepFailed(entry: WorkLogEntry): boolean {
  if (!isToolStep(entry) || !workEntryDisplayIndicatesToolFailure(entry)) return false;
  const item = entry.structuredPayload;
  return !(item?.type === "command_execution" && item.exitCode === 1 && stepKind(entry) === "search");
}

function commandName(command: string): string {
  const text = commandDisplayText(command);
  return text.length <= LONGEST_COMMAND && !text.includes("\n")
    ? text
    : (commandProgramName(command) ?? "a command");
}

export function failedStepName(entry: WorkLogEntry): string {
  if (entry.command)
    return `${commandName(entry.command)} ${entry.toolLifecycleStatus === "declined" ? "declined" : "failed"}`;
  return stepKind(entry) === "edit" ? "A file change failed" : "1 step failed";
}

/** Null when the provider gives no times or the thought took less than a second. */
function thoughtTime(entries: ReadonlyArray<WorkLogEntry>): string | null {
  let ms = 0;
  for (const { structuredPayload: item } of entries) {
    if (item?.startedAt && item.completedAt)
      ms += DateTime.toEpochMillis(item.completedAt) - DateTime.toEpochMillis(item.startedAt);
  }
  return ms >= 1000 ? formatDuration(Math.round(ms / 1000) * 1000) : null;
}

function fact(kind: StepKind, entries: ReadonlyArray<WorkLogEntry>): string {
  switch (kind) {
    case "thought": {
      const time = thoughtTime(entries);
      return time ? `thought ${time}` : "thought";
    }
    case "search":
      return "searched code";
    case "read": {
      const command = entries.length === 1 ? entries[0]!.command : undefined;
      const name = command && /([\w.@-]+\.\w+)["']?\s*$/.exec(commandDisplayText(command))?.[1];
      return name ? `read ${name}` : `read ${entries.length} ${entries.length === 1 ? "file" : "files"}`;
    }
    case "command":
      return entries.length === 1
        ? `ran ${commandName(entries[0]!.command ?? "")}`
        : `ran ${entries.length} commands`;
    default: {
      const { summary } = summarizeToolGroup(entries);
      return summary.charAt(0).toLowerCase() + summary.slice(1);
    }
  }
}

function byKind(entries: ReadonlyArray<WorkLogEntry>) {
  const groups = new Map<StepKind, WorkLogEntry[]>();
  for (const entry of entries) {
    const group = groups.get(stepKind(entry));
    if (group) group.push(entry);
    else groups.set(stepKind(entry), [entry]);
  }
  return groups;
}

/** "Thought 2s · searched code · read 3 files", in the order the work happened. */
export function stepFacts(entries: ReadonlyArray<WorkLogEntry>): string {
  const text = [...byKind(entries)].map(([kind, group]) => fact(kind, group)).join(" · ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** What a finished answer did, in one line: "read 3 files, changed 3 files". */
export function answerFacts(entries: ReadonlyArray<WorkLogEntry>): string {
  // `answerProblem` names a command that failed, and its later run too.
  const failed = new Set(entries.filter(stepFailed).map((entry) => entry.command ?? entry.id));
  const groups = byKind(entries.filter((entry) => !failed.has(entry.command ?? entry.id)));
  groups.delete("thought");
  groups.delete("update");
  return [...groups].map(([kind, group]) => fact(kind, group)).join(", ");
}

/** The failed steps of a finished answer. `open` means that no later run of the same command passed. */
export function answerProblem(
  entries: ReadonlyArray<WorkLogEntry>,
): { readonly text: string; readonly open: boolean } | null {
  const failed = entries.filter(stepFailed);
  if (failed.length === 0) return null;
  const open = failed.some(
    (entry) =>
      !entry.command ||
      !entries
        .slice(entries.indexOf(entry) + 1)
        .some((later) => later.command === entry.command && !stepFailed(later)),
  );
  const text = failed.length === 1 ? failedStepName(failed[0]!) : `${failed.length} steps failed`;
  return { text: open ? text : `${text}, then passed`, open };
}

/** The icon for a leg shows the work with the most effect. */
export function stepIcon(entries: ReadonlyArray<WorkLogEntry>): WorkEntryIconName {
  const found = new Set(entries.map(stepKind));
  if (found.has("edit")) return "square-pen";
  if (found.has("command")) return "terminal";
  if (found.has("other")) return "wrench";
  if (found.has("search")) return "search";
  return found.has("read") ? "eye" : "brain";
}

/** The last heading of a thought and the text under it. Providers put headings in bold on their own line. */
export function liveThought(detail: string): { readonly title: string; readonly body: string } {
  const heading = [...detail.matchAll(/^[ \t]*\*\*([^*\r\n]+)\*\*[ \t]*$/gm)].at(-1);
  const body = (heading ? detail.slice(heading.index + heading[0].length) : detail)
    .slice(-600)
    .replace(/`+|\*\*|~~|^#{1,6} /gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return { title: heading?.[1]?.trim() ?? "Thinking", body };
}
