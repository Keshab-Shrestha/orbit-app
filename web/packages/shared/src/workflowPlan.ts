import * as DateTime from "effect/DateTime";
import { parseSchedule, nextRun } from "./workflowSchedule.ts";

export type MethodResults = {
  runs: number;
  passed: number;
  retries: number | null;
  elapsed: number | null;
  tokens: number | null;
};
export type MethodTransfer = {
  id: string;
  origin: string;
  stages: string[];
  verified: number;
  last: number;
  expires: number;
  writes: boolean;
  approval: boolean;
  trained: boolean;
  modelMatch: boolean;
};
export type TransferReview = {
  issue: string;
  preview?: WorkflowIdea;
  links: {
    id: string;
    destination: string;
    issued: number;
    status: string;
    withdrawn: boolean;
    before: MethodResults;
    after: MethodResults;
  }[];
};
export type WorkflowIdea = {
  transfer?: MethodTransfer;
  id: string;
  project: string;
  name: string;
  kind: "team" | "batch";
  count: number;
  rejected: number;
  corrections: number;
  elapsed: number | null;
  review: number | null;
  tokens: number | null;
  models: string[];
  skills: string[];
  recent: number[];
  steps: { agentId: string; prompt: string }[];
  dismissed: boolean;
  version: string;
};
export type PilotModel = { instanceId: string; model: string };
export type PilotLimits = { minutes: number; tokens: number; dollars: number; perMillion: number };
export type PilotReport = {
  id: string;
  elapsed: number;
  finished: number;
  results: { result: string; findings: readonly string[]; blocked: boolean }[];
  passed: boolean;
};
export function needsWorkflowApproval(prompt: string) {
  return /^(?:Orbit approval:\s*required)|\b(?:send|post|publish|submit|deploy|push|upload|purchase|pay|order|transfer funds|invite|mail|notify|book|dispatch|delete|remove|merge)\b/im.test(
    prompt,
  );
}
export const pilotKey = (id: string) => /^pilot_([a-f0-9]{24})_\d+$/.exec(id)?.[1];
export const checkpointPrefix = "Orbit checkpoint:";
export const recoveryPrefix = "Orbit recovery:";
export function needsCheckpoint(prompt: string) {
  return /^\s*Orbit (?:checkpoint|recovery):/im.test(prompt);
}
export function recoveryStep(prompt: string) {
  return /^\s*Orbit recovery:/im.test(prompt);
}
export const checkPrefix = "Orbit check: ";
export const outputPrefix = "Orbit output: ";
export function requirementsForStep(prompt: string) {
  const lines = prompt.split(/\r?\n/).map((s) => s.trim());
  const checks = lines
    .filter((s) => s.startsWith(checkPrefix))
    .map((s) => s.slice(checkPrefix.length).trim());
  const files = lines
    .filter((s) => s.startsWith(outputPrefix))
    .map((s) => s.slice(outputPrefix.length).trim().normalize("NFC"));
  const invalid = files.some(
    (name) =>
      !name ||
      name.length > 400 ||
      /[\\:*?\[\]\x00-\x1f]/.test(name) ||
      name.split("/").some((p) => !p || p === "." || p === ".." || p.toLowerCase() === ".git"),
  );
  return {
    checks,
    files,
    invalid:
      invalid ||
      files.length > 32 ||
      new Set(files.map((s) => s.toLowerCase())).size !== files.length,
  };
}
export function workflowKey(text: string) {
  return text
    .toLowerCase()
    .normalize("NFC")
    .replace(/\b\d{4}-\d\d-\d\d\b/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
export function scheduleFromText(input: string) {
  const match =
    /^\s*(?:please\s+)?(every\s+(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|day|weekday|morning)|daily|weekly|on weekdays)(?:\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?\s*[,.:–-]?\s+/i.exec(
      input,
    );
  if (!match || !input.slice(match[0].length).trim()) return null;
  const key = match[1]!.toLowerCase();
  const meridiem = match[4]?.toLowerCase();
  let hour = Number(match[2] ?? 9);
  if (hour > 23 || Number(match[3] ?? 0) > 59 || (meridiem && (hour < 1 || hour > 12))) return null;
  if (meridiem) hour = (hour % 12) + (meridiem === "pm" ? 12 : 0);
  const day =
    key === "weekly"
      ? "Mon"
      : key.includes("weekday")
        ? "weekday"
        : /morning|daily|every day/.test(key)
          ? "day"
          : key.slice(6, 9);
  const every =
    "Every " +
    day[0]!.toUpperCase() +
    day.slice(1) +
    " at " +
    String(hour).padStart(2, "0") +
    ":" +
    (match[3] ?? "00");
  const schedule = every
    .replace("Every Day", "Every day")
    .replace("Every Weekday", "Every weekday");
  return nextRun(parseSchedule(schedule), DateTime.toDateUtc(DateTime.makeUnsafe(0)))
    ? {
        schedule,
        text: input.slice(match[0].length).trim(),
        assumed: !match[2] || key === "weekly",
      }
    : null;
}
export function planText(request: string) {
  const parsed = scheduleFromText(request);
  const text = parsed?.text ?? request.trim();
  const parts = text
    .split(
      /\n(?=\s*(?:[-*]|\d+[.)])\s+)|\s*(?:→|->|;\s+|\bthen\s+|(?:,\s+(?:and\s+)?|\band\s+)(?=(?:review|check|prepare|collect|summarize|validate|write|translate|identify|generate|compare|verify|compile|create|audit)\b))\s*/i,
    )
    .map((p) =>
      p
        .trim()
        .replace(/^(?:[-*]|\d+[.)])\s+/, "")
        .replace(/[,;]$/, "")
        .trim(),
    )
    .filter(Boolean);
  return {
    schedule: parsed?.schedule,
    assumed: parsed?.assumed,
    parts: parts.length <= 8 ? parts : [...parts.slice(0, 7), parts.slice(7).join("\n")],
  };
}
export function draftPrompt(text: string) {
  const clean = text.trim();
  const files = [...clean.matchAll(/(?:^|\n)\s*(?:output|save to|write to):\s*([^\n]+)/gi)].map(
    (m) => m[1]!.trim(),
  );
  const criterion = /\b(check|audit|inspect|verify|validate|review)\b/i.test(clean)
    ? "Report what you inspected, any exceptions and the evidence for your conclusion."
    : "Return the requested result and explain how you checked it against the instructions.";
  return [clean, ...files.map((f) => outputPrefix + f), checkPrefix + criterion].join("\n");
}
