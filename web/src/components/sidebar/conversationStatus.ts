import { jobState, STATE_WORDS, type Bot } from "../../orbit/bots/useBots";
import type { SidebarThreadStatus } from "../Sidebar.logic";
import type { SidebarThreadSummary } from "../../types";

export interface ConversationStatus {
  readonly word: string;
  readonly className: string;
}

const LIVE = "text-[var(--orbit-live)]";
const WARN = "text-[var(--orbit-warn)]";
const DANGER = "text-[var(--orbit-danger)]";
const DONE = "text-[var(--orbit-success)]";
// Softer than "Failed": the owner often stops a chat on purpose.
const STOPPED = "text-[color-mix(in_srgb,var(--orbit-danger)_70%,var(--muted-foreground))]";
const QUIET = "text-muted-foreground";

/** The newest message as one plain line. The text can stop in the middle of a link. */
export function messageLine(preview: SidebarThreadSummary["source"]["latestMessagePreview"]) {
  if (!preview) return null;
  const line = preview.text
    .replace(/!?\[([^\]]*)\](?:\([^)]*\)?)?/g, "$1")
    .replace(/```\w*/g, " ")
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!line) return null;
  return preview.role === "user" ? `You: ${line}` : line;
}

/** The state of a chat as a word. The color only supports the word. */
export function conversationStatus(
  status: SidebarThreadStatus,
  lastRun: SidebarThreadSummary["latestRun"],
): ConversationStatus {
  switch (status) {
    case "preparing":
      return { word: "Setting up", className: LIVE };
    case "working":
      return { word: "Working", className: LIVE };
    case "waiting":
      // The owner does nothing here. Only "Needs you" asks for attention.
      return { word: "Waiting", className: "text-foreground" };
    case "approval":
    case "input":
    case "request":
      return { word: "Needs you", className: WARN };
    case "limited":
      return { word: "Limited", className: WARN };
    case "failed":
      return { word: "Failed", className: DANGER };
    case "ready":
      switch (lastRun?.status) {
        case "completed":
          return { word: "Done", className: DONE };
        case "cancelled":
        case "interrupted":
          return { word: "Stopped", className: STOPPED };
        case "failed":
          return { word: "Failed", className: DANGER };
        default:
          return { word: "Ready", className: QUIET };
      }
  }
}

/** The open job of a bot chat, or null when the chat has none. */
export function botJobStatus(bot: Bot, threadId: string): { status: ConversationStatus; summary: string } | null {
  const job = bot.jobs.find((row) => row.thread === threadId && row.open);
  if (!job) return null;
  switch (jobState(job)) {
    case "waiting":
      return { status: { word: STATE_WORDS.waiting, className: WARN }, summary: "Waits for your OK" };
    case "failed":
      return { status: { word: STATE_WORDS.failed, className: DANGER }, summary: "A part needs you" };
    default:
      return { status: { word: STATE_WORDS.working, className: LIVE },
        summary: `${job.parts.filter((part) => part.state === "completed").length} of ${job.parts.length} parts done` };
  }
}
