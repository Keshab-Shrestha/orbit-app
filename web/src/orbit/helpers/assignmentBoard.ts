import type { OrchestrationV2ProjectedTurnItem, TaskRun } from "@orbit/contracts";
import { runEvidence, taskEvidenceItems } from "@orbit/shared/runEvidence";
import type { TeamAssignment } from "./teamActivity";

export const lanes = ["Needs attention", "Working", "Waiting", "Completed", "Stopped"] as const;
type Lane = (typeof lanes)[number];

function laneFor(row: TeamAssignment): Lane {
  if (["Stopped", "Cancelled", "Interrupted"].includes(row.status)) return "Stopped";
  if (row.needsHelp || row.approval || row.status === "Failed" || row.delivery === "Failed")
    return "Needs attention";
  if (row.status === "Result returned" || row.status === "Done") return "Completed";
  if (row.status.startsWith("Waiting") || row.status === "Pending" || row.status === "Queued")
    return "Waiting";
  return row.active ? "Working" : "Waiting";
}

type Supplied = NonNullable<TaskRun["skillContext"]>["included"][number];
export interface SkillLine {
  label: string;
  names: string;
  kind: "invoked" | "reported" | "pending" | "failed" | "supplied";
}

function skillLines(
  supplied: readonly Supplied[],
  calls: ReadonlyMap<string, SkillLine["kind"]>,
  answer: string,
): SkillLine[] {
  const byName = new Map<string, Supplied | null>();
  for (const skill of supplied) {
    const key = skill.name.trim().toLowerCase();
    byName.set(key, byName.has(key) ? null : skill);
  }
  const lookup = (name: string) =>
    supplied.find((skill) => skill.id === name) ?? byName.get(name.toLowerCase());
  const display = (skill: Supplied) => {
    const unique = byName.get(skill.name.trim().toLowerCase());
    if (!unique) return skill.name + " (" + skill.id + ")";
    return skill.id?.startsWith("user:") ? skill.name + " (shared)" : skill.name;
  };
  const invoked = new Set<string>();
  const pending = new Set<string>();
  const failed = new Set<string>();
  const reported = new Set<string>();
  for (const [name, state] of calls) {
    const skill = lookup(name);
    const label = skill ? display(skill) : name;
    if (state === "invoked") invoked.add(label);
    else if (state === "pending") pending.add(label);
    else failed.add(label);
  }
  // Only accept explicit first-person attribution or a terminal receipt from
  // the scoped assistant answer. Never infer use from the prompt or a mention.
  const lines = answer.trim().split(/\r?\n/);
  let fenced = false;
  for (const [index, raw] of lines.entries()) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || !/^\S/.test(raw)) continue;
    const line = raw.replaceAll("**", "").replaceAll("`", "").trim();
    const footer = index === lines.length - 1 && /^Skills applied:\s*(.+)$/i.exec(line);
    const method = /^(?:Method:\s*)?I (?:applied|used) ([\w.-]+)(?= \(| to | for |[.]?$)/i.exec(line);
    const names = footer ? footer[1]!.split(",") : method ? [method[1]!] : [];
    for (const rawName of names) {
      const skill = lookup(rawName.trim().replace(/\.$/, ""));
      if (skill && !invoked.has(display(skill))) reported.add(display(skill));
    }
  }
  const loaded = new Set(supplied.map(display).filter((name) =>
    !invoked.has(name) && !reported.has(name) && !pending.has(name) && !failed.has(name)
  ));
  const result: SkillLine[] = [];
  function add(kind: SkillLine["kind"], label: string, names: Set<string>) {
    if (names.size) result.push({kind, label, names: [...names].join(", ")});
  }
  add("invoked", "Skill invoked", invoked);
  add("reported", "Used (agent report)", reported);
  add("pending", "Invoking skill", pending);
  add("failed", "Invocation unsuccessful", failed);
  add("supplied", "Skill supplied", loaded);
  return result;
}

export function assignmentActivity(
  run: TaskRun | undefined,
  runs: readonly TaskRun[],
  entries: readonly OrchestrationV2ProjectedTurnItem[],
  unscoped = false,
) {
  const local = entries.filter((entry) => entry.visibility === "local");
  // The same chat can be reused for different assignments. Never inherit another task's checks.
  const runtimeIds = run?.history?.runtimeIds;
  const items = run
    ? runtimeIds?.length
      ? local.filter(({ item }) => item.runId && runtimeIds.includes(item.runId))
      : taskEvidenceItems(local, run, runs)
    : !unscoped
      ? []
      : local;
  const calls = new Map<string, SkillLine["kind"]>();
  let answer = "";
  let step = "";
  for (const { item } of items) {
    const live = item.status === "running" || item.status === "waiting";
    if (item.type === "assistant_message") {
      answer = item.status === "completed" && !item.streaming ? item.text : "";
    }
    if (item.type === "dynamic_tool") {
      if (
        item.toolName?.toLowerCase() === "skill" &&
        item.input &&
        typeof item.input === "object" &&
        "skill" in item.input &&
        typeof item.input.skill === "string" &&
        item.input.skill.trim()
      ) {
        const name = item.input.skill.trim();
        const output = item.output;
        const rejected = output && typeof output === "object" &&
          "isError" in output && output.isError === true;
        if (calls.get(name) !== "invoked") {
          if (item.status === "completed" && !rejected) calls.set(name, "invoked");
          else if (live || item.status === "pending") calls.set(name, "pending");
          else if (item.status !== "idle") calls.set(name, "failed");
        }
      }
      if (live) step = item.toolName ?? "Using a tool";
    } else if (live) {
      switch (item.type) {
        case "file_change":
          step = "Editing files";
          break;
        case "command_execution":
          step = "Running a command";
          break;
        case "file_search":
          step = "Searching files";
          break;
        case "web_search":
          step = "Searching the web";
          break;
        case "assistant_message":
          step = "Writing a response";
          break;
      }
    }
  }
  const lines = skillLines(run?.skillContext?.included ?? [], calls, answer);
  const skills = lines.map(({ label, names }) => label + " · " + names);
  return { items, skills, lines, step };
}

export function boardCard(
  row: TeamAssignment,
  runs: readonly TaskRun[],
  entries: readonly OrchestrationV2ProjectedTurnItem[],
) {
  const run = runs.find((r) => r.id === row.attempt && r.threadId === row.threadId);
  const { items, skills, lines, step } = assignmentActivity(
    run,
    runs,
    row.runtimeId && !run ? entries.filter(entry => entry.item.runId === row.runtimeId) : entries,
    !row.taskId && !row.remote,
  );
  const lane = laneFor(row);
  const check = runEvidence(lane === "Completed" ? "done" : null, items, {required:run?.skillContext?.requiredChecks,approval:!!row.approval});
  let status = row.status;
  if (check?.blocked) status = check.label;
  else if (lane === "Completed" && row.verifiedBy) status = row.verifiedBy;
  else if (check?.label === "Verified") status = "Checks passed";
  else if (lane === "Completed") status = "Reported done";
  else if (lane === "Needs attention") {
    if (row.approval) status = "Needs approval";
    else if (row.delivery === "Failed" || row.status === "Failed") status = "Failed";
    else status = row.stop ?? "Needs you";
  } else if (status === "Pending") status = "Queued";
  const detail =
    (check?.blocked ? check.detail : "") || row.queueNote || (row.needsHelp ? row.resolution ?? row.description : lane === "Working" ? step : "");
  return {
    row,
    status,
    skills,
    lines,
    lane: check?.blocked ? ("Needs attention" as const) : lane,
    detail,
  };
}

// A prerequisite is not a delegator. Only resolve unique local parent threads.
// Never let a malformed lineage loop hide nodes or recurse indefinitely.
export function delegationParents(rows: readonly TeamAssignment[], managerId?: string) {
  const threads = new Map<string, number | null>();
  rows.forEach(({ threadId, remote }, index) => {
    if (threadId && !remote && threadId !== managerId)
      threads.set(threadId, threads.has(threadId) ? null : index);
  });
  const parents = rows.map((row) =>
    row.originThread ? (threads.get(row.originThread) ?? null) : null,
  );
  return parents.map((parent, index) => {
    const seen = new Set([index]);
    for (let p = parent; p != null; p = parents[p] ?? null) {
      if (seen.has(p)) return null;
      seen.add(p);
    }
    return parent;
  });
}

// A stale timestamp is a reason to inspect, never permission to retry.
export function quietMinutes(row: TeamAssignment, now: number) {
  if (!row.active || row.approval || row.needsHelp || row.queueNote || !row.updatedAt) return null;
  const minutes = Math.floor((now - Date.parse(row.updatedAt)) / 60000);
  return minutes >= 15 ? minutes : null;
}

export function runProgress(row: Pick<TeamAssignment, "runtimeId">, entries: readonly OrchestrationV2ProjectedTurnItem[]) {
  const actions = new Set(["command_execution", "file_change", "dynamic_tool", "file_search", "web_search", "mcp_tool_call"]);
  let finished = 0;
  let failed = 0;
  let report = "";
  let step = "";
  if (row.runtimeId) for (const entry of entries) {
    const { item } = entry;
    if (entry.visibility !== "local" || item.runId !== row.runtimeId) continue;
    if (item.type === "assistant_message" && !item.streaming && item.text.trim()) report = item.text.trim();
    if (!actions.has(item.type)) continue;
    const unsuccessful = item.status === "failed" || (item.status === "completed" &&
      item.type === "command_execution" && (item.outputIndicatesFailure || !!item.exitCode));
    if (unsuccessful) failed++;
    else if (item.status === "completed") finished++;
    if (item.status === "running") {
      step = item.type === "command_execution" ? "Running a command" : item.type === "file_change" ? "Editing files" :
        item.type === "web_search" ? "Searching the web" : item.type === "file_search" ? "Searching files" : "Using a tool";
    }
  }
  return { finished, failed, report, step };
}
