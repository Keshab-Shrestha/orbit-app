import type { OrbitStatusTone } from "../ui";

// ADR-113. A second agent checks a finished task run. The verifier works in its own chat thread and answers with one line for each
// criterion. The line holds a token that this check made up. Orbit reads the last answer of the verifier, never the report of the agent
// that did the work, and an old answer cannot pass because it does not hold the token.

/** The most criteria that one check holds. */
export const MAX_CRITERIA = 12;

const SUBJECT = "vfy:";
const TOKEN = "vtok:";
const COUNT = "vn:";

export interface VerifyRef {
  /** The id of the task that is checked. */
  readonly taskId: string;
  readonly token: string;
  readonly count: number;
}

/** The labels of the task of one check. Each is at most 40 characters (a task id has 36 characters). */
export function verifyLabels(ref: VerifyRef): string[] {
  return [`${SUBJECT}${ref.taskId}`, `${TOKEN}${ref.token}`, `${COUNT}${ref.count}`];
}

export function parseVerifyLabels(labels: ReadonlyArray<string>): VerifyRef | null {
  const find = (prefix: string) => labels.find((label) => label.startsWith(prefix))?.slice(prefix.length);
  const taskId = find(SUBJECT);
  const token = find(TOKEN);
  const count = Number(find(COUNT));
  if (!taskId || !token || !Number.isInteger(count) || count < 1 || count > MAX_CRITERIA) return null;
  return { taskId, token, count };
}

/** A token for one check: 8 letters and digits from a random id. */
export function verifyToken(randomId: string): string {
  return randomId.replace(/[^a-z0-9]/gi, "").slice(0, 8).toLowerCase();
}

/** The criteria of a task: its list items ("- ", "* ", "1. "), at most 12. With no list, one criterion made from the title. */
export function criteriaOf(task: { readonly title: string; readonly detail: string }): string[] {
  const items = task.detail
    .split("\n")
    .map((line) => /^\s*(?:[-*•]|\d+[.)])\s+(.+?)\s*$/.exec(line)?.[1])
    .filter((item): item is string => item !== undefined && item !== "");
  return items.length > 0 ? items.slice(0, MAX_CRITERIA) : [`The task is complete: ${task.title.trim()}`];
}

/** The first message of the verifier. It names the line format that `parseVerdict` reads. */
export function verifyPrompt(input: { readonly title: string; readonly criteria: ReadonlyArray<string>; readonly token: string }): string {
  const list = input.criteria.map((criterion, index) => `${index + 1}. ${criterion}`).join("\n");
  return [
    `You check the work of another agent. Task: ${input.title.trim()}`,
    "Do not trust any report. Look at the files and run the checks yourself. Do not change any file.",
    `Criteria:\n${list}`,
    "Answer with exactly one line for each criterion, in this form, and nothing else is read:",
    `CRITERION <number> #${input.token}: met|unmet|unobserved - <one short reason>`,
    "Use met only for what you saw yourself. Use unobserved for what you could not check. Keep the token as it is.",
  ].join("\n\n");
}

export type CriterionStatus = "met" | "unmet" | "unobserved" | "missing";

export interface VerifyVerdict {
  readonly label: "Verified by review" | "Not met" | "Incomplete";
  readonly tone: OrbitStatusTone;
  /** One entry for each criterion, in order. */
  readonly criteria: ReadonlyArray<{ readonly status: CriterionStatus; readonly note: string }>;
}

/**
 * The verdict from the last answer of the verifier.
 * A line counts only with the token of this check. The last line for a criterion wins.
 * The run is verified only when every criterion is met. A criterion with no line is "missing", never a pass.
 */
export function parseVerdict(text: string | null, ref: Pick<VerifyRef, "token" | "count">): VerifyVerdict {
  const lastByIndex = new Map<number, { status: CriterionStatus; note: string }>();
  for (const line of (text ?? "").split("\n")) {
    const match = /^\s*CRITERION\s+(\d+)\s+#([a-z0-9]+)\s*:\s*(met|unmet|unobserved)\b\s*[-:–—]?\s*(.*)$/i.exec(line);
    if (match === null || match[2]!.toLowerCase() !== ref.token) continue;
    lastByIndex.set(Number(match[1]), { status: match[3]!.toLowerCase() as CriterionStatus, note: match[4]!.trim() });
  }
  const criteria = Array.from({ length: ref.count }, (_, index) => lastByIndex.get(index + 1) ?? { status: "missing" as const, note: "" });
  if (criteria.some((criterion) => criterion.status === "unmet")) return { label: "Not met", tone: "danger", criteria };
  if (criteria.every((criterion) => criterion.status === "met")) return { label: "Verified by review", tone: "success", criteria };
  return { label: "Incomplete", tone: "warn", criteria };
}
