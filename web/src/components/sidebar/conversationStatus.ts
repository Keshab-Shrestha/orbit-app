import type { SidebarThreadStatus } from "../Sidebar.logic";
import type { SidebarThreadSummary } from "../../types";

export interface ConversationStatus {
  readonly word: string;
  readonly className: string;
}

const LIVE = "text-[var(--orbit-live)]";
const WARN = "text-[var(--orbit-warn)]";
const DANGER = "text-[var(--orbit-danger)]";
const QUIET = "text-muted-foreground";

/** The state of a chat as a word. The color only supports the word. */
export function conversationStatus(
  status: SidebarThreadStatus,
  lastRun: SidebarThreadSummary["latestRun"],
  isUnread: boolean,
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
          return { word: "Done", className: isUnread ? "text-[var(--orbit-success)]" : QUIET };
        case "cancelled":
        case "interrupted":
          return { word: "Stopped", className: QUIET };
        case "failed":
          return { word: "Failed", className: DANGER };
        default:
          return { word: "Ready", className: QUIET };
      }
  }
}
