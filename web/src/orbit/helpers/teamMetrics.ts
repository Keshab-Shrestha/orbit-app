import type { OrchestrationV2ProjectedTurnItem, ThreadId } from "@orbit/contracts";
import * as DateTime from "effect/DateTime";
import type { TeamAssignment } from "./teamActivity";
import { phase } from "./teamFlow";
import { delegationParents, runProgress } from "./assignmentBoard";

type Measure = { done: number; total: number; unit: string };

export function reportedProgress(text: string): Measure | undefined {
  if (!/\d/.test(text)) return;
  let measure: Measure | undefined;
  let fenced = false;
  for (const raw of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) fenced = !fenced;
    if (fenced) continue;
    const line = raw.replaceAll("**", "").trim();
    const match = /^(?:[-•] )?(?:(?:overall(?: progress)?|progress)\s*[:–—-]\s*)?(?:(completed|finished|processed)\s+)?(\d{1,9})\s*(?:\/|\s+of\s+)\s*(\d{1,9})\s+(folders?|files?|pages?|items?|steps?|tasks?|chapters?|entries|records?|batches|tests?|documents?|sections?|modules?)\b(?:\s+(?:are |have been )?(done|complete|completed|finished|processed))?\s*(?:[.!]|$)/i.exec(line);
    if (!match || !(match[1] || match[5] || /progress|overall/i.test(match[0]))) continue;
    const done = Number(match[2]);
    const total = Number(match[3]);
    if (total > 0 && done <= total) measure = { done, total, unit: match[4]!.toLowerCase() };
  }
  return measure;
}

type Entries = readonly OrchestrationV2ProjectedTurnItem[];

function workMeasure(row: Pick<TeamAssignment, "runtimeId" | "reported" | "result">, entries: Entries) {
  let newest: Measure | undefined;
  let timestamp = -Infinity;
  for (let i = entries.length - 1; i >= 0; i--) {
    const { item, visibility } = entries[i]!;
    if (!row.runtimeId || visibility !== "local" || item.runId !== row.runtimeId) continue;
    const stamp = item.updatedAt ? DateTime.toEpochMillis(item.updatedAt) : 0;
    if (stamp <= timestamp) continue;
    let candidate: Measure | undefined;
    if (item.type === "todo_list" && item.steps.length) {
      candidate = { done: item.steps.filter(s => s.status === "completed").length, total: item.steps.length, unit: "plan steps" };
    }
    if (item.type === "assistant_message" && !item.streaming && item.status === "completed") {
      candidate = reportedProgress(item.text);
    }
    if (candidate) { newest = candidate; timestamp = stamp; }
  }
  return newest ?? reportedProgress(row.reported ?? "") ?? reportedProgress(row.result ?? "");
}

export function teamMetrics(rows: readonly TeamAssignment[], byThread: ReadonlyMap<ThreadId, Entries>, managerId?: ThreadId) {
  const parents = delegationParents(rows);
  const roots = rows.filter((_, i) => parents[i] === null);
  const manager = rows.find(r => managerId && r.threadId === managerId && !r.remote);
  const lead = manager ?? (roots.length === 1 ? roots[0] : undefined);
  const batches = new Set(roots.map(r => r.originThread === managerId ? r.batchId : undefined));
  const batch = !manager && managerId && batches.size === 1 ? roots[0]?.batchId : undefined;
  const seen = new Set<string>();
  let finished = 0;
  let failed = 0;
  let updated = 0;
  let operation = "";
  let report = "";
  let measure: Measure | undefined;
  if (batch && managerId) {
    const entries = byThread.get(managerId) ?? [];
    measure = workMeasure({ runtimeId: batch }, entries);
    report = runProgress({ runtimeId: batch }, entries).report;
  }
  for (const row of rows) {
    const entries = !row.remote && row.threadId ? byThread.get(row.threadId) ?? [] : [];
    const progress = runProgress(row, entries);
    if (row === lead) {
      measure ??= workMeasure(row, entries);
      report ||= progress.report || row.reported || "";
    }
    updated = Math.max(updated, Date.parse(row.updatedAt ?? row.startedAt ?? "") || 0);
    if (phase(row) === "Working" && progress.step && !operation) operation = row.name + " · " + progress.step;
    if (!row.runtimeId || seen.has(row.runtimeId) || !entries.length) continue;
    seen.add(row.runtimeId);
    finished += progress.finished;
    failed += progress.failed;
    for (const { item, visibility } of entries) {
      if (visibility === "local" && item.runId === row.runtimeId && item.updatedAt)
        updated = Math.max(updated, DateTime.toEpochMillis(item.updatedAt));
    }
  }
  return { measure, finished, failed, updated, operation, report, tracked: seen.size };
}
