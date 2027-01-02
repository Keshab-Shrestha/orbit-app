import { CheckCircle2, CircleAlert, Inbox, RotateCw } from "lucide-react";
import { useState, type ReactNode } from "react";
import { RailPane } from "../nav/RailPane";
import { ListEntry, ListSearch, ListSection } from "../nav/ContextList";
import { ago } from "../helpers/format";
import type { useInbox } from "./useInbox";
import type { ApprovalGroup } from "./Approvals";
import { byType, isRecovering, typeOf, type Decision } from "./decisions";

export function focusKey(row: Decision) {
  if (row.thread) return "thread:" + row.thread;
  if (row.task) return "task:" + row.task.id;
  if (row.goal) return "goal:" + row.goal.goalTaskId;
  if (row.operation) return "operation:" + row.operation.id;
  return row.id;
}
/** The rail opens one list of approvals with this key and its type. */
export const GROUP_KEY = "type:";
export type UpdateRow = {
  id: string;
  title: string;
  detail: string;
  thread?: string | undefined;
  open?: () => void;
  content?: ReactNode;
  count?: number;
};
export type QueueName = "Requires you" | "Recovering" | "Updates";
export type Focus = { tab: QueueName; id: string | null };

export function InboxRail({
  inbox,
  rows,
  focus,
  choose,
  updates,
  groups,
}: {
  groups: readonly ApprovalGroup[];
  inbox: ReturnType<typeof useInbox>;
  rows: readonly UpdateRow[];
  focus: Focus;
  choose: (value: Focus) => void;
  updates: number;
}) {
  const [query, setQuery] = useState("");
  const { pending, later, recovering, recoveringTasks } = inbox.decisions;
  const needle = query.trim().toLowerCase();
  const matches = (a: string, b: string) => (a + " " + b).toLowerCase().includes(needle);
  const now = new Date();
  const sections = [
    {
      title: "Requires you",
      icon: Inbox,
      tone: "attention",
      count: pending.length + groups.reduce((sum, group) => sum + group.count, 0),
      entries: [...[...pending.toSorted(byType), ...later].map((d) => ({
        id: focusKey(d),
        title: d.title,
        detail: (d.until ? "Snoozed · " : typeOf(d) + " · ") + d.reason + " · " + d.group,
        time: ago(d.time, now),
        icon: CircleAlert,
      })), ...groups.map((group) => ({ id: GROUP_KEY + group.type, title: group.type, detail: group.count + " to review", time: "", icon: CircleAlert }))],
    },
    {
      title: "Recovering",
      icon: RotateCw,
      tone: "recovery",
      count: recovering.length + recoveringTasks.length,
      entries: [...recovering.map((g) => {
        const p = g.portions.find(isRecovering);
        return {
          id: g.goalTaskId,
          title:
            inbox.tasks.find((t) => t.id === g.goalTaskId)?.title ?? p?.title ?? "Team recovery",
          detail:
            [p?.agentName, p?.dispatchError || p?.dispatchState].filter(Boolean).join(" · ") ||
            "Automatic retry",
          icon: RotateCw,
          time: ago(g.updatedAt, now),
        };
      }), ...recoveringTasks.map(({task, reason}) => ({
        id: "task/" + task.id, title: task.title, detail: reason, icon: RotateCw, time: ago(task.updatedAt, now),
      }))],
    },
    {
      title: "Updates",
      icon: CheckCircle2,
      tone: "updates",
      count: updates,
      entries: rows.map((r) => ({
        id: r.id,
        title: r.title,
        detail: r.detail,
        icon: CheckCircle2,
        time: "",
      })),
    },
  ] as const;
  return (
    <RailPane fallback={null}>
      <ListSearch label="Search inbox" value={query} onChange={setQuery} />
      <div className="context-list">
        {sections.map(({ title, icon, tone, count, entries }) => {
          const shown = entries.filter((r) => matches(r.title, r.detail));
          return (
            <ListSection
              key={title}
              title={title}
              icon={icon}
              count={needle ? shown.length : count}
              tone={tone}
              active={focus.tab === title}
              searching={!!needle}
              show={() => choose({ tab: title, id: null })}
            >
              {shown.map((r) => (
                <ListEntry
                  key={r.id}
                  title={r.title}
                  description={r.detail}
                  leading={<r.icon size={15} aria-hidden />}
                  tail={r.time && <small>{r.time}</small>}
                  active={focus.id === r.id && focus.tab === title}
                  onClick={() => choose({ tab: title, id: r.id })}
                />
              ))}
              {!shown.length && (
                <p className="px-2 py-1.5 text-xs text-muted-foreground">
                  {needle
                    ? "No matches"
                    : title === "Requires you"
                      ? "Nothing needs your input"
                      : title === "Recovering"
                        ? "No retries in progress"
                        : "No new updates"}
                </p>
              )}
            </ListSection>
          );
        })}
      </div>
    </RailPane>
  );
}
