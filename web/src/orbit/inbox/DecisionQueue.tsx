import { GROUP_KEY, InboxRail, focusKey, type UpdateRow, type Focus } from "./InboxRail";
import { useRailListOpen } from "../nav/RailPane";
import { AuthOrchestrationOperateScope } from "@orbit/contracts";
import { useEnvironmentScope } from "../../state/session";
import { markInboxSeen } from "./inboxSeen";
import { useEffect, useState, type ReactNode } from "react";
import type { ApprovalGroup } from "./Approvals";
import { CheckCircle2, Clock3, RotateCw, Inbox } from "lucide-react";
import { GoalPanel } from "../helpers/GoalPanel";
import { OperationLink } from "../automations/OperationProgress";
import { Reply } from "../automations/ExecutionTimeline";
import type { Task } from "../api";
import { ago } from "../helpers/format";
import type { useInbox } from "./useInbox";
import { byType, deferDecision, isRecovering, typeOf, type Decision } from "./decisions";
import { ReassignPortion } from "../../components/chat/ReassignPortion";

type Data = ReturnType<typeof useInbox>;
function Snooze({ item }: { item: Decision }) {
  const [open, set] = useState(false);
  if (item.until)
    return (
      <button type="button" className="bt-action" onClick={() => deferDecision(item.id, 0)}>
        Restore · {new Date(item.until).toLocaleString()}
      </button>
    );
  if (!open)
    return (
      <button type="button" className="bt-action" onClick={() => set(true)}>
        <Clock3 size={13} /> Snooze
      </button>
    );
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const input = e.currentTarget.elements.namedItem("until") as HTMLInputElement;
        const time = Date.parse(input.value);
        if (!(time > Date.now())) {
          input.setCustomValidity("Choose a future time");
          input.reportValidity();
          return;
        }
        deferDecision(item.id, time);
      }}
    >
      <input
        required
        name="until"
        type="datetime-local"
        aria-label="Snooze until"
        className="rounded-md border px-2 py-1"
        onInput={(e) => e.currentTarget.setCustomValidity("")}
      />
      <button className="bt-action">Save</button>
      <button className="bt-action" type="button" onClick={() => set(false)}>
        Cancel
      </button>
    </form>
  );
}
function DecisionRow({
  item,
  onBack,
  inbox,
  pick,
}: {
  item: Decision;
  onBack?: () => void;
  inbox: Data;
  pick: (task: Task) => void;
}) {
  const [open, set] = useState(!!onBack && !item.task);
  const toggle = () => item.task ? pick(item.task) : open && onBack ? onBack() : set(!open);
  const { thread, goal, operation } = item;
  const goalTask = goal && inbox.tasks.find((t) => t.id === goal.goalTaskId);
  const env = inbox.environmentId;
  const operate = useEnvironmentScope(env, AuthOrchestrationOperateScope);
  return (
    <article className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-decision=""
          aria-expanded={open}
          className="min-w-44 flex-1 text-left"
          onClick={toggle}
        >
          <span className="block text-xs text-[var(--bt-accent)] break-words">
            {item.reason}{" "}
            <span className="text-muted-foreground"> · {ago(item.time, new Date())}</span>
          </span>
          <strong className="break-words">{item.title}</strong>
        </button>
        <button
          className="bt-action"
          type="button"
          onClick={toggle}
        >
          {open ? "Close" : item.reason === "Answer requested" ? "Answer" : "Review"}
        </button>
        <Snooze item={item} />
      </div>
      {open && env && thread && !operate && (
        <p>Read only. Responding requires permission to operate this machine.</p>
      )}
      {open && env && thread && operate && (
        <>
          <p className="text-xs text-muted-foreground">
            {item.reason === "Approval requested"
              ? "Approval permits the selected action within the scope shown. Declining blocks the request."
              : "Respond in the original conversation below."}
          </p>
          <div className="flex h-[min(65vh,650px)] flex-col overflow-hidden rounded-(--surface-radius) border p-2">
            <Reply
              environment={env}
              thread={thread}
              title={item.title}
              backLabel="Close review"
              back={toggle}
            />
          </div>
        </>
      )}
      {open && goal && !operate && (
        <p>Read only. Project controls require permission to operate this machine.</p>
      )}
      {open && goal && operate && (
        <>
          {goal.status === "proposed" && (
            <p>
              Approving authorizes the proposed work. Rejecting returns the plan to the manager.
            </p>
          )}
          <GoalPanel goal={goal} tasks={inbox.tasks} />
          {goalTask && (
            <button type="button" className="bt-action" onClick={() => pick(goalTask)}>
              Open task review
            </button>
          )}
          {env &&
            goal.status === "approved" &&
            goal.portions.map(
              (p, i) =>
                p.dispatchState === "needs_attention" &&
                !p.execution?.paused && (
                  <div className="border-t pt-2" key={p.assignmentId ?? i}>
                    <strong>{p.title}</strong>
                    <p>{p.dispatchError}</p>
                    <ReassignPortion goal={goal} index={i} environmentId={env} />
                  </div>
                ),
            )}
        </>
      )}
      {open && operation && <OperationLink row={operation} />}
    </article>
  );
}
export function DecisionQueue({
  inbox,
  pick,
  children,
  updates,
  forceUpdates,
  rows,
  approvals,
}: {
  inbox: Data;
  /** What else the owner approves, one list for each type. */
  approvals: readonly ApprovalGroup[];
  pick: (task: Task) => void;
  children: ReactNode;
  updates: number;
  forceUpdates: boolean;
  rows: readonly UpdateRow[];
}) {
  const { pending, later, recovering, recoveringTasks, connected, loading, unavailable } = inbox.decisions;
  const rail = useRailListOpen();
  const [focus, setFocus] = useState<Focus>({
    tab: forceUpdates ? "Updates" : "Requires you",
    id: null,
  });
  const tab = focus.tab;
  const decision =
    tab === "Requires you"
      ? [...pending, ...later].find((row) => focusKey(row) === focus.id)
      : undefined;
  const recovery =
    tab === "Recovering" ? recovering.find((g) => g.goalTaskId === focus.id) : undefined;
  const retry = tab === "Recovering" ? recoveringTasks.find(r => "task/" + r.task.id === focus.id) : undefined;
  const manager = inbox.decisions.visibleThread(recovery?.managerThreadId);
  const update = tab === "Updates" ? rows.find((r) => r.id === focus.id) : undefined;
  const [query, search] = useState("");
  const operate = useEnvironmentScope(inbox.environmentId, AuthOrchestrationOperateScope);
  const choose = (next: Focus) => {
    setFocus(next);
    search("");
    if (next.tab === "Updates") {
      const nextRow = rows.find((r) => r.id === next.id);
      if (!nextRow?.thread || !operate || !inbox.environmentId) nextRow?.open?.();
    }
    if (next.tab === "Requires you") {
      const row = [...pending, ...later].find((r) => focusKey(r) === next.id);
      if (row?.task) pick(row.task);
    }
  };
  useEffect(() => {
    if (tab === "Updates" && !focus.id) markInboxSeen();
  }, [tab, focus.id]);
  const needle = rail ? "" : query.toLowerCase().trim();
  const picked = focus.id?.startsWith(GROUP_KEY) ? focus.id.slice(GROUP_KEY.length) : null;
  // Each type has its own list. Snoozed decisions stand below them.
  const groups = new Map<string, Decision[]>();
  for (const row of picked ? [] : pending.toSorted(byType).concat(later)
    .filter((row) => [row.title, row.group, row.reason, typeOf(row)].join(" ").toLowerCase().includes(needle))) {
    const title = row.until ? "Snoozed" : typeOf(row);
    groups.set(title, [...(groups.get(title) ?? []), row]);
  }
  const shownApprovals = approvals.filter((group) => (picked ? group.type === picked : group.type.toLowerCase().includes(needle)));
  const incomplete = !connected || unavailable || loading || inbox.operationsOffline;
  return (
    <div className="space-y-4">
      <InboxRail inbox={inbox} rows={rows} focus={focus} choose={choose} updates={updates} groups={approvals} />
      {!rail && (
        <div className="bt-toolbar">
          <div className="bt-choice">
            {(
              [
                ["Requires you", pending.length + approvals.reduce((sum, group) => sum + group.count, 0), Inbox],
                ["Recovering", recovering.length + recoveringTasks.length, RotateCw],
                ["Updates", updates, CheckCircle2],
              ] as const
            ).map(([label, n, Icon]) => (
              <button
                type="button"
                key={label}
                aria-pressed={tab === label}
                onClick={() => choose({ tab: label, id: null })}
              >
                <Icon size={14} />
                {label} · {n}
              </button>
            ))}
          </div>
          {tab === "Requires you" && (
            <input
              type="search"
              aria-label="Search decisions"
              placeholder="Search decisions"
              value={query}
              onChange={(e) => search(e.target.value)}
              className="rounded-lg border bg-transparent px-3 py-1 text-sm"
            />
          )}
        </div>
      )}
      {(decision?.task || recovery || retry || update) && !((manager || update?.thread) && operate && inbox.environmentId) && (
        <button type="button" className="bt-action" onClick={() => choose({ tab, id: null })}>
          ← {tab}
        </button>
      )}
      {incomplete && (
        <p role="status" className="text-xs text-muted-foreground">
          {!connected
            ? "Primary machine offline"
            : unavailable
              ? "Run history unavailable"
              : loading
                ? "Syncing assignments…"
                : "Operations unavailable"}{" "}
          · Counts may be incomplete
        </p>
      )}
      {decision ? (
        <section className="bt-panel">
          <DecisionRow
            key={focusKey(decision)}
            onBack={() => choose({tab,id:null})}
            item={decision}
            inbox={inbox}
            pick={pick}
          />
        </section>
      ) : (
        tab === "Requires you" && (
          <div
            className="space-y-3"
            onKeyDown={(e) => {
              if (
                !(e.target instanceof HTMLButtonElement) ||
                !e.target.hasAttribute("data-decision") ||
                !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)
              )
                return;
              const buttons = Array.from(
                e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-decision]"),
              );
              const index = buttons.indexOf(e.target);
              e.preventDefault();
              buttons[
                e.key === "Home"
                  ? 0
                  : e.key === "End"
                    ? buttons.length - 1
                    : (index + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length
              ]?.focus();
            }}
          >
            {!pending.length && !approvals.length && later.length > 0 && !needle && (
              <p className="text-xs">All pending decisions are snoozed.</p>
            )}
            {!groups.size && !shownApprovals.length && !incomplete && (
              <div className="bt-panel">
                <strong>{needle ? "No matching decisions" : "Nothing requires your input"}</strong>
                <p className="text-xs text-muted-foreground">
                  Completed work is in Updates.
                </p>
              </div>
            )}
            {[...groups].map(([title, items]) => (
              <section key={title} className="inbox-type" aria-label={title}>
                <h2>{title}<small>{items.length}</small></h2>
                <div className="bt-panel divide-y">{items.map((item) => <DecisionRow key={item.id} item={item} inbox={inbox} pick={pick} />)}</div>
              </section>
            ))}
            {picked && <button type="button" className="bt-action" onClick={() => choose({ tab, id: null })}>← Everything</button>}
            {shownApprovals.map(({ type, count, content }) => (
              <section key={type} className="inbox-type bot-asks" aria-label={type}>
                <h2>{type}<small>{count}</small></h2>
                {content}
              </section>
            ))}
          </div>
        )
      )}
      {tab === "Recovering" && !recovery && (retry ? [retry] : recoveringTasks).map(({task, reason}) => (
        <section className="bt-panel" key={task.id}>
          <strong>{task.title}</strong>
          <p>{reason}</p>
          <button type="button" className="bt-action mt-2" onClick={() => pick(task)}>View details</button>
        </section>
      ))}
      {tab === "Recovering" && !retry &&
        (!recovering.length && !recoveringTasks.length ? (
          <p className="bt-panel">No automatic retries in progress.</p>
        ) : (
          (recovery ? [recovery] : recovering).map((goal) => (
            <section className="bt-panel" key={goal.goalTaskId}>
              <strong>
                {inbox.tasks.find((t) => t.id === goal.goalTaskId)?.title ?? "Team recovery"}
              </strong>
              {goal.portions.filter(isRecovering).map((p, i) => (
                <p key={i}>
                  {p.agentName} · {p.title} · {p.dispatchError || p.dispatchState}{" "}
                  {p.checkAfter && " · Next check " + new Date(p.checkAfter).toLocaleString()}
                </p>
              ))}
              {manager && operate && inbox.environmentId && (
                <div className="my-3 flex h-[min(60vh,600px)] flex-col overflow-hidden">
                  <Reply
                    key={manager}
                    thread={manager}
                    environment={inbox.environmentId}
                    title="Recovery · Manager chat"
                    backLabel="All recoveries"
                    back={() => choose({ tab, id: null })}
                  />
                </div>
              )}
              <details
                key={recovery ? "selected" : "all"}
                open={recovery && !manager ? true : undefined}
              >
                <summary>Progress and controls</summary>
                <GoalPanel goal={goal} tasks={inbox.tasks} />
              </details>
            </section>
          ))
        ))}
      {tab === "Updates" &&
        (update?.thread && inbox.environmentId && operate ? (
          <section className="bt-panel">
            {update.open && (
              <button className="bt-action mb-2" type="button" onClick={update.open}>
                View details
              </button>
            )}
            <div className="flex h-[min(65vh,650px)] flex-col overflow-hidden">
              <Reply
                key={update.id}
                thread={update.thread}
                environment={inbox.environmentId}
                title={update.title}
                backLabel="All updates"
                back={() => choose({ tab, id: null })}
              />
            </div>
          </section>
        ) : (
          <div className="space-y-4">{update?.content ?? children}</div>
        ))}
    </div>
  );
}
