import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

export type ChatPoint = { id: string; kind: string; time: string | null; label: string };
export type Anchor = { id: string; offset: number };
export type Navigation = {
  land?: (target: Landing) => boolean;
  points: () => ChatPoint[];
  jump: (id: string) => boolean;
  back: () => boolean;
  canReturn: () => boolean;
  collapse: () => void;
  expanded: boolean;
};
type Landing = { message?: string; run?: string };
let pending: { key: string; target: Landing; until: number } | undefined;
export function requestLanding(key: string, target: Landing) {
  if (!target.message && !target.run) return;
  pending = {key, target, until: Date.now() + 8000};
  const active = chatNavigation.get(key);
  if (active?.land?.(target)) pending = undefined;
}
export function consumeLanding(key: string, nav: Navigation) {
  if (pending?.key !== key) return;
  if (Date.now() > pending.until || nav.land?.(pending.target)) pending = undefined;
}

export const chatNavigation = new Map<string, Navigation>();

export function chatPoints(rows: readonly MessagesTimelineRow[]) {
  const points: ChatPoint[] = [];
  const finished = new Set(rows.flatMap((row) => (row.kind === "assistant-meta" ? [row.message.id] : [])));
  for (const row of rows) {
    const add = (kind: string, label: string) =>
      points.push({
        id: row.id,
        kind,
        label: label.slice(0, 140).replace(/\s+/g, " ").trim(),
        time: row.createdAt,
      });
    if (row.kind === "message") {
      const m = row.message;
      if (m.role === "user")
        add(
          /^(?:decision|next step|goal|constraint)(?: \[.*?\])?:/i.test(m.text.trimStart())
            ? "Decision"
            : "Request",
          m.text || "Attachment",
        );
      else if (
        m.role === "assistant" &&
        !m.streaming &&
        m.text.trim() &&
        (row.showAssistantMeta || finished.has(m.id) || row.assistantTurnDiffSummary)
      ) {
        add("Result", m.text);
        if (row.assistantTurnDiffSummary) add("Checkpoint", "File changes · " + m.text);
      }
    } else if (row.kind === "proposed-plan") add("Plan", "Proposed plan");
    else if (row.kind === "work-toggle" && row.hasFailure) add("Failure", row.summary);
    else if (row.kind === "event") {
      const item = row.projectedItem.item;
      if (item.type === "checkpoint") add("Checkpoint", "Work checkpoint");
      else if (item.type === "approval_request" || item.type === "user_input_request")
        add("Decision", item.type === "approval_request" ? "Approval request" : "Question");
      else if (item.status === "failed") add("Failure", "Failed operation");
    }
  }
  return points.reverse();
}
