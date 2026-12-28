import type { SidebarThreadStatus } from "../Sidebar.logic";
import type { SidebarThreadSummary } from "../../types";

const dotStyles = {
  done: "bg-[var(--orbit-success)]",
  stopped: "border-2 border-[var(--orbit-danger)]",
  failed: "bg-[var(--orbit-danger)]",
  working: "bg-[var(--orbit-live)] orbit-live-dot",
  waiting: "border-2 border-[var(--orbit-warn)]",
  attention: "bg-[var(--orbit-warn)]",
  ready: "bg-muted-foreground/70",
};

type DotState = keyof typeof dotStyles;

export function conversationState(
  status: SidebarThreadStatus,
  lastRun: SidebarThreadSummary["latestRun"],
  woke: boolean,
): DotState {
  switch (status) {
    case "preparing":
    case "working":
      return "working";
    case "failed":
      return "failed";
    case "waiting":
      return "waiting";
    case "ready":
      if (woke) return "attention";
      switch (lastRun?.status) {
        case "completed":
          return "done";
        case "cancelled":
        case "interrupted":
          return "stopped";
        case "failed":
          return "failed";
        default:
          return "ready";
      }
    default:
      return "attention";
  }
}

export function ConversationDot({ state }: { state: DotState }) {
  return (
    <span
      aria-hidden
      data-conversation-state={state}
      className={`inline-block size-[7px] shrink-0 rounded-full forced-colors:border forced-colors:border-current ${dotStyles[state]}`}
    />
  );
}
