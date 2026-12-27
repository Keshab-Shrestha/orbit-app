import type { ComputerOutcome } from "../computer/ComputerClient.ts";

// The Improver tool. These helpers are pure: they build the helper socket command from the tool input and word every outcome as
// compact plain text for the model. The hub decides what is small, what is a proposal and what is refused.

export type ImproveAction = "review" | "read" | "edit";
export type ImproveKind = "soul" | "skill";

export interface ImproveInput {
  readonly action: ImproveAction;
  readonly kind?: ImproveKind | undefined;
  readonly target?: string | undefined;
  readonly text?: string | undefined;
  readonly why?: string | undefined;
  readonly evidence?: ReadonlyArray<string> | undefined;
}

export interface ImproveText {
  readonly ok: boolean;
  readonly text: string;
}

export type ImproveCommand =
  | { readonly cmd: "improve"; readonly op: "review" }
  | { readonly cmd: "improve"; readonly op: "read"; readonly kind: ImproveKind; readonly target: string }
  | {
      readonly cmd: "improve";
      readonly op: "edit";
      readonly kind: ImproveKind;
      readonly target: string;
      readonly text: string;
      readonly why: string;
      readonly evidence?: ReadonlyArray<string>;
      readonly caller_task_id?: string;
    };

/** Longest detail excerpt in a `low:` line. */
const DETAIL_EXCERPT = 160;
/** Longest owner note in a `low:` line. */
const NOTE_EXCERPT = 200;

const need = (what: string): ImproveText => ({ ok: false, text: `${what} Fix it and call improve again.` });

/** The socket command for a tool call, or the words that say what is missing. `callerTaskId` is the task of the calling run, when known. */
export const toImproveCommand = (input: ImproveInput, callerTaskId?: string): ImproveCommand | ImproveText => {
  if (input.action === "review") return { cmd: "improve", op: "review" };
  const target = input.target?.trim() ?? "";
  if (input.kind === undefined) return need('"kind" is soul or skill.');
  if (target === "") return need('"target" is an agent (soul) or an own skill id (skill).');
  if (input.action === "read") return { cmd: "improve", op: "read", kind: input.kind, target };
  const why = input.why?.trim() ?? "";
  if (input.text === undefined || input.text.trim() === "") return need('edit needs "text": the FULL new text.');
  if (why === "") return need('edit needs "why": the reason, with task ids.');
  const evidence = (input.evidence ?? []).map((e) => e.trim()).filter((e) => e !== "");
  return {
    cmd: "improve",
    op: "edit",
    kind: input.kind,
    target,
    text: input.text,
    why,
    ...(evidence.length === 0 ? {} : { evidence }),
    ...(callerTaskId === undefined ? {} : { caller_task_id: callerTaskId }),
  };
};

const UNAVAILABLE: ImproveText = {
  ok: false,
  text: "Improve is not available now (the Orbit helper is not connected). Tell the owner. Do not try again.",
};

type Obj = Readonly<Record<string, unknown>>;
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const list = (value: unknown): ReadonlyArray<Obj> =>
  Array.isArray(value) ? value.filter((v): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)) : [];
const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();
const cut = (value: string, max: number): string => {
  const line = oneLine(value);
  return line.length > max ? `${line.slice(0, max)}...` : line;
};
const excerpt = (value: string): string => cut(value, DETAIL_EXCERPT);

/** A hub refusal passes through as text. Store failures get one fixed sentence. */
const refusal = (reply: Obj): ImproveText => {
  const code = str(reply.code);
  if (code === "STORE_UNAVAILABLE" || code === "INTERNAL") {
    return { ok: false, text: "The Orbit store failed, so nothing changed. Tell the owner. Do not try again." };
  }
  const message = str(reply.message);
  return { ok: false, text: message === "" ? `The hub refused the call${code === "" ? "" : ` (${code})`}.` : message };
};

/** The ok reply of the hub, or the failure words. */
const open = (outcome: ComputerOutcome): { readonly reply: Obj } | { readonly failed: ImproveText } => {
  if (outcome.kind === "unavailable") return { failed: UNAVAILABLE };
  return outcome.reply.ok === true ? { reply: outcome.reply } : { failed: refusal(outcome.reply) };
};

/** The answer of `review`: one line per agent with its weakest tasks, then the skills and the last improvements. */
export const describeReview = (outcome: ComputerOutcome): ImproveText => {
  const opened = open(outcome);
  if ("failed" in opened) return opened.failed;
  const { reply } = opened;
  const lines: Array<string> = ["Agents (last 30 days):"];
  const agents = list(reply.agents);
  if (agents.length === 0) lines.push("  none");
  for (const a of agents) {
    const avg = num(a.avgRating);
    lines.push(
      `${str(a.id)} | ${str(a.name)} | ${str(a.tier)} | ${str(a.department)} | ${num(a.tasks) ?? 0} tasks | ${num(a.ratings) ?? 0} rated | avg ${avg === null ? "-" : avg.toFixed(1)}`,
    );
    for (const low of list(a.low).slice(0, 5)) {
      lines.push(`  low: ${str(low.taskId)} | ${oneLine(str(low.title))} | rating ${num(low.rating) ?? "-"} | note: ${cut(str(low.note), NOTE_EXCERPT) || "-"} | ${excerpt(str(low.detail))}`);
    }
  }
  lines.push("Skills:");
  const skills = list(reply.skills);
  if (skills.length === 0) lines.push("  none");
  for (const s of skills) lines.push(`${str(s.id)} | ${str(s.name)} | ${oneLine(str(s.description))}`);
  lines.push("Recent improvements (do not send these ideas again if rejected or reverted):");
  const recent = list(reply.recent);
  if (recent.length === 0) lines.push("  none");
  for (const r of recent) lines.push(`${str(r.state)} | ${str(r.kind)} | ${str(r.targetName)} | ${oneLine(str(r.why))}`);
  return { ok: true, text: lines.join("\n") };
};

/** The answer of `read`: a header line, then the text as it is. */
export const describeRead = (outcome: ComputerOutcome): ImproveText => {
  const opened = open(outcome);
  if ("failed" in opened) return opened.failed;
  const { reply } = opened;
  const version = num(reply.version);
  const header = `${str(reply.kind)} ${str(reply.target)} | ${str(reply.name)}${version === null ? "" : ` | version ${version}`}`;
  return { ok: true, text: `${header}\n---\n${str(reply.text)}` };
};

/** The answer of `edit`: the message of the hub (applied, proposed). A refusal passes through. */
export const describeEdit = (outcome: ComputerOutcome): ImproveText => {
  const opened = open(outcome);
  if ("failed" in opened) return opened.failed;
  const { reply } = opened;
  const message = str(reply.message);
  return { ok: true, text: message === "" ? `The edit is ${str(reply.state) || "recorded"}.` : message };
};

export const describeImprove = (outcome: ComputerOutcome, action: ImproveAction): ImproveText =>
  action === "review" ? describeReview(outcome) : action === "read" ? describeRead(outcome) : describeEdit(outcome);
