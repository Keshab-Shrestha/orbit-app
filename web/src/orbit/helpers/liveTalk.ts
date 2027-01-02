import { goalConversation, replayTimeline, type RoomSource, type RoomSteps } from "./goalRoomModel";

// The Live view of Team activity: who says what to whom in one chat and its agents. Pure rules, no hooks.

/** One side of the talk: a chat id, the owner, the whole team, or Orbit itself. */
export const YOU = "you";
export const EVERYONE = "everyone";
export const ORBIT = "orbit";

export interface TalkLine {
  readonly key: string;
  readonly at: number;
  readonly from: string;
  readonly to: string;
  /** What happens, between the two names: "gave work to". */
  readonly verb: string;
  readonly text: string;
}
/** The work of one agent, for a chat whose own messages do not say it. */
export interface TalkWork {
  readonly id: string;
  readonly title: string;
  readonly startedAt: string | undefined;
  readonly endedAt: string | null;
  readonly result: string | null | undefined;
}

const WAKE = "bot-wake:";
const bullets = (text: string) => text.split("\n").filter((line) => line.startsWith("- ")).join("\n");

/** The last words of each turn. An agent also writes small notes while it works, and its own chat shows those. */
function lastWords(source: RoomSource): RoomSource {
  const last = new Map<string, string>();
  for (const item of source.items) if (item.type === "assistant_message" && item.runId && item.text?.trim() && !item.streaming) last.set(item.runId, item.id);
  return { ...source, items: source.items.filter((item) => item.type !== "assistant_message" || !item.runId || !last.has(item.runId) || last.get(item.runId) === item.id) };
}

/** Every message of the chat and its agents, oldest first. */
export function liveTalk(all: ReadonlyArray<RoomSource>, work: ReadonlyArray<TalkWork>): ReadonlyArray<TalkLine> {
  const sources = all.map(lastWords);
  const members = new Set(sources.map((source) => source.threadId));
  const lead = sources.find((source) => source.isManager);
  if (!lead) return [];
  const lines: TalkLine[] = [];
  const briefed = new Set<string>();
  const answered = new Set<string>();
  for (const message of goalConversation(sources)) {
    const { key, at, text } = message;
    if (message.kind === "owner") {
      lines.push({ key, at, text, from: YOU, to: message.receiverThreadId ?? EVERYONE, verb: "wrote to" });
      continue;
    }
    const from = message.senderThreadId ?? lead.threadId;
    if (message.kind === "assigned") {
      const to = message.receiverThreadId ?? lead.threadId;
      const isFirst = from === lead.threadId && !briefed.has(to);
      if (isFirst) briefed.add(to);
      lines.push({ key, at, text, from, to, verb: isFirst ? "gave work to" : "wrote to" });
      continue;
    }
    answered.add(from);
    lines.push({ key, at, text, from, to: message.receiverThreadId ?? YOU, verb: message.receiverThreadId ? "reported to" : "answered" });
  }
  for (const item of lead.items) {
    if (item.type !== "user_message" || item.roomPost || !item.text?.trim()) continue;
    if (item.senderThreadId !== undefined) {
      // A chat outside this team gave the work.
      if (!members.has(item.senderThreadId)) lines.push({ key: `${lead.threadId}:${item.id}`, at: item.at, from: item.senderThreadId, to: lead.threadId, verb: "gave work to", text: item.text });
      continue;
    }
    const isWake = item.messageId?.startsWith(WAKE) === true;
    // The server also writes to the bot when a part ends. The report of the worker shows that already.
    if (!isWake && item.creationSource === "server") continue;
    lines.push({ key: `${lead.threadId}:${item.id}`, at: item.at, from: isWake ? ORBIT : YOU, to: lead.threadId, verb: isWake ? "woke" : "asked", text: isWake ? bullets(item.text) : item.text });
  }
  for (const event of replayTimeline([], sources)) {
    if (event.kind === "decision") lines.push({ key: event.key, at: event.at, from: event.threadId, to: YOU, verb: "needs", text: event.text });
  }
  for (const { id, title, startedAt, endedAt, result } of work) {
    if (!briefed.has(id) && startedAt) lines.push({ key: `start:${id}`, at: Date.parse(startedAt), from: lead.threadId, to: id, verb: "gave work to", text: title });
    if (!answered.has(id) && result?.trim() && endedAt) lines.push({ key: `end:${id}`, at: Date.parse(endedAt), from: id, to: lead.threadId, verb: "reported to", text: result });
  }
  return lines.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
}

/** The last command to one person, and what came back after it. */
export function exchange(lines: ReadonlyArray<TalkLine>, id: string, team: ReadonlySet<string>): { readonly sent: TalkLine | undefined; readonly back: TalkLine | undefined } {
  // The reports of its agents are not commands to the lead.
  const at = lines.findLastIndex((line) => line.to === id && !team.has(line.from));
  const back = lines.findLast((line, index) => index > at && line.from === id && !team.has(line.to));
  return { sent: lines[at], back };
}

/** The steps of the newest turn. An old list says nothing about the work of now. */
export function stepsOf(source: RoomSource | undefined): RoomSteps | undefined {
  const run = source?.items.findLast((item) => item.runId)?.runId;
  const steps = source?.items.findLast((item) => item.steps && item.runId === run)?.steps;
  return steps?.total ? steps : undefined;
}

/** One short line of a message, without its Markdown signs. */
export const gist = (text: string) => text.replace(/```[\s\S]*?```/g, " ").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^\s*(?:[#>]+|[-*+]|\d+\.)\s+/gm, "").replace(/[*`]/g, "").replace(/\s+/g, " ").trim().slice(0, 200);
