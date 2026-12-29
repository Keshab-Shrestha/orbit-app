import type { UpdateRow } from "../inbox/InboxRail";
import { History } from "lucide-react";
import { DecisionQueue } from "../inbox/DecisionQueue";
import { OperationLink } from "../automations/OperationProgress";
import { TimelineButton } from "../automations/ExecutionTimeline";
import { macDesktop } from "../../lib/macDefaults";
import { BoardPage } from "./Board";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { SkillChangesView } from "../knowledge/SkillChanges";
import { ImprovementsView } from "../helpers/ImprovementsSection";
import { InboxItemPanel, type InboxItem } from "../helpers/InboxItemPanel";
import { useOrbitApi, useOrbitQuery, type Agent, type OrbitApi, type Task } from "../api";
import { ago, agentName } from "../helpers/format";
import { attentionTasks, isInboxEmpty, scheduledToShow } from "../inbox/inboxModel";
import { markInboxSeen, readInboxSeen } from "../inbox/inboxSeen";
import { useInbox } from "../inbox/useInbox";
import { orbitPageMeta } from "../orbitPages";
import { isOpenReply } from "../overview/ReplyCard";
import { QueryView } from "../overview/controls";
import { Card, EmptyState, ErrorLine, LoadState, OrbitPage, Section } from "../ui";
import { RepliesView, type RepliesData } from "./Replies";

const meta = orbitPageMeta("work");
const DESCRIPTION =
  "Board reviews, failed tasks, scheduled results, reply drafts and app proposals.";

const loadImprovements = (api: OrbitApi) => api.improvements.list();
const load = (api: OrbitApi) =>
  Promise.all([api.agents.list(), api.replies.list(), api.replies.status()]);

/** The Inbox tab of Work (ADR-078, ADR-079). Opening it marks the scheduled results as seen. */
export function InboxPage({ tabs }: { readonly tabs?: ReactNode } = {}) {
  const api = useOrbitApi();
  const inbox = useInbox();
  const hash = useRouterState({ select: (state) => state.location.hash });
  const navigate = useNavigate();
  // The list uses the time of the last look from before this visit, so what is new now stays on the page until the owner leaves.
  const [seenBefore] = useState(() => readInboxSeen());
  const [picked, setPicked] = useState<InboxItem | null>(null);
  const [learningOpen, setLearningOpen] = useState(hash === "improvement-review");
  useEffect(() => {
    if (hash === "improvement-review") setLearningOpen(true);
  }, [hash]);
  const pickTask = (task: Task, status: string) =>
    macDesktop
      ? void navigate({ to: "/orbit/work", search: { tab: "inbox" }, hash: task.id })
      : setPicked({
          id: task.id,
          title: task.title,
          detail: task.detail,
          status,
          agentName: task.agentId === null ? null : agentName(agents, task.agentId),
          isBoardTask: true,
        });
  const pickScheduled = (task: (typeof scheduled)[number], status: string) => {
    const threadId = task.threadId;
    const environmentId = inbox.environmentId;
    setPicked({
      id: task.id,
      title: task.title,
      detail: task.prompt,
      status,
      agentName: null,
      runNote: [
        task.lastRunAt ? `Last run: ${new Date(task.lastRunAt).toLocaleString()}` : null,
        task.lastRunError ? `Error: ${task.lastRunError}` : null,
      ]
        .filter((part): part is string => part !== null)
        .join(". "),
      thread: threadId && environmentId ? { environmentId, threadId } : undefined,
      onOpenChat:
        threadId && environmentId
          ? () =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: { environmentId, threadId },
              })
          : undefined,
    });
  };
  const extra = useOrbitQuery(["agents", "replies"], load);
  const improvements = useOrbitQuery(["improvements"], loadImprovements);
  useEffect(() => {
    if (!macDesktop) markInboxSeen();
  }, []);

  const agents: ReadonlyArray<Agent> = extra.status === "ready" ? extra.data[0] : [];
  const { needsYou, failed: failures } = attentionTasks(inbox.reviewTasks ?? inbox.tasks);
  const failed = macDesktop ? failures.filter(t => !inbox.decisions.routed.has(t.id)) : failures;
  const scheduled = scheduledToShow(inbox.scheduled, seenBefore);
  const openRepliesCount =
    extra.status === "ready" ? extra.data[1].filter(isOpenReply).length : inbox.replies.length;
  const { memory, skills, telegram, goals, improvements: improvementsWaiting } = inbox.counts;
  const operations = inbox.operationAlerts ?? [];
  const nothing =
    !operations.length &&
    isInboxEmpty(
      inbox.status,
      needsYou.length +
        failed.length +
        scheduled.length +
        openRepliesCount +
        inbox.proposals.length +
        memory +
        skills +
        telegram +
        goals +
        improvementsWaiting,
    );

  const reports = macDesktop
    ? [
        ...inbox.decisions.reports,
        ...inbox.tasks.filter(
          (t) => {
            if (inbox.decisions.routed.has(t.id)) return false;
            const team = inbox.decisions.returnedTeams.get(t.id);
            if (team && (t.state === "done" || t.state === "needs-you"))
              return !seenBefore || team.updatedAt > seenBefore;
            return t.state === "done" &&
              (!t.labels.includes("from-chat") || inbox.decisions.verified.has(t.id)) &&
              (!seenBefore || t.updatedAt > seenBefore);
          },
        ),
      ]
    : needsYou;
  const rows: UpdateRow[] = [];
  if (macDesktop) {
    for (const t of [...reports, ...failed]) {
      const team = inbox.decisions.returnedTeams.get(t.id);
      const detail = t.state === "failed" ? "Failed" : team ? "Team results returned" : inbox.decisions.verified.has(t.id)
        ? "Completed · Verified" : t.state === "done" ? "Completed" : "Task report";
      const open = () => pickTask(t, detail);
      rows.push({
        id: "task:" + t.id,
        title: t.title,
        detail: t.agentId ? detail + " · " + agentName(agents, t.agentId) : detail,
        thread: inbox.decisions.visibleThread(team?.managerThreadId ?? inbox.decisions.latestThreads.get(t.id)),
        open,
        content: <TaskSection title={detail} tasks={[t]} agents={agents} onPick={open} />,
      });
    }
    for (const t of scheduled) {
      const detail = t.lastRunStatus === "failed" ? "Last run failed" : "Finished";
      const open = () => pickScheduled(t, detail);
      rows.push({
        id: "schedule:" + t.id,
        title: t.title,
        detail: "Schedule · " + detail,
        thread: inbox.decisions.visibleThread(t.threadId),
        open,
        content: (
          <button className="bt-action" type="button" onClick={open}>
            {t.title} · {detail}
          </button>
        ),
      });
    }
    const drafts = extra.status === "ready" ? extra.data[1].filter(isOpenReply) : inbox.replies;
    for (const draft of drafts)
      rows.push({
        id: "draft:" + draft.id,
        title: draft.sender || draft.message || draft.app,
        detail: draft.app + " · Draft reply",
        content: (
          <QueryView query={extra} what="reply draft">
            {(data) => <RepliesView key={draft.id} data={[[draft], data[2]]} api={api} embedded />}
          </QueryView>
        ),
      });
    for (const proposal of inbox.proposals)
      rows.push({
        id: "proposal:" + proposal.id,
        title: proposal.appName || proposal.name || "Artifact proposal",
        detail: "Artifact · " + proposal.action,
        open: () => void navigate({ to: "/orbit/library", search: { tab: "artifacts" } }),
      });
    if (memory)
      rows.push({
        id: "memory",
        title: "Memory suggestions",
        detail: memory + " to review",
        count: memory,
        open: () => void navigate({ to: "/orbit/memory", search: { tab: "facts" } }),
      });
    if (skills)
      rows.push({
        id: "skills",
        title: "Skills to review",
        detail: skills + " pending",
        count: skills,
        open: () =>
          void navigate({ to: "/orbit/library", search: { tab: "skills", skillView: "pending" } }),
      });
    if (telegram)
      rows.push({
        id: "telegram",
        title: "Telegram chats",
        detail: telegram + " pending",
        count: telegram,
        open: () => void navigate({ to: "/settings/connections", search: { tab: "channels" } }),
      });
    if (improvementsWaiting)
      rows.push({
        id: "learning",
        title: "Learning & improvements",
        detail: improvementsWaiting + " to review",
        count: improvementsWaiting,
        open: () => {
          setLearningOpen(true);
          void navigate({
            to: "/orbit/work",
            search: { tab: "inbox" },
            hash: "improvement-review",
          });
        },
      });
  }
  const updateCount = rows.reduce((sum, r) => sum + (r.count ?? 1), 0);
  const updates = (
    <>
      {macDesktop && updateCount === 0 && (
        <p className="text-sm text-muted-foreground">No new reports or drafts.</p>
      )}
      <TaskSection
        title={macDesktop ? "Task reports" : "Needs you"}
        tasks={reports}
        agents={agents}
        onPick={(task) => pickTask(task, "Review")}
      />
      <TaskSection
        title="Failed"
        tasks={failed}
        agents={agents}
        onPick={(task) => pickTask(task, "Failed")}
      />
      {scheduled.length > 0 ? (
        <Section title={`Primary environment schedules (${scheduled.length})`}>
          {macDesktop && (
            <p className="text-xs text-muted-foreground">
              Opening Updates marks scheduled results as seen. Failures stay here until resolved.
            </p>
          )}
          <ul className="flex flex-col gap-2">
            {scheduled.map((task) => (
              <li key={task.id}>
                <button
                  type="button"
                  onClick={() =>
                    pickScheduled(
                      task,
                      task.lastRunStatus === "failed" ? "Last run failed" : "Finished",
                    )
                  }
                  className="w-full cursor-pointer text-left"
                >
                  <Card className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="min-w-0 flex-1 break-words text-[length:var(--orbit-text-body)] font-semibold max-sm:basis-full">
                      {task.title}
                    </span>
                    <span className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
                      {task.lastRunStatus === "failed" ? "Last run failed" : "Finished"}
                    </span>
                  </Card>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {inbox.proposals.length > 0 ? (
        <Section title={`Artifact proposals (${inbox.proposals.length})`}>
          <Card className="flex flex-wrap items-center gap-3">
            <span className="min-w-0 flex-1 text-[length:var(--orbit-text-body)]">
              {inbox.proposals.length === 1
                ? "An agent proposed an artifact change."
                : "Agents proposed artifact changes."}{" "}
              You approve each one on the Artifacts page.
            </span>
            <Button
              size="orbit"
              variant="outline"
              render={<Link to="/orbit/library" search={{ tab: "artifacts" }} />}
            >
              Open Artifacts
            </Button>
          </Card>
        </Section>
      ) : null}

      {!macDesktop && (
        <PageLinkSection
          title={`Plans waiting for your OK (${goals})`}
          count={goals}
          text="Review proposed assignments, pilot results or project limits before continuing."
          action="Open Goals"
          to="/orbit/work"
          search={{ tab: "board", view: "goals" }}
        />
      )}
      <PageLinkSection
        title={`Memory suggestions (${memory})`}
        count={memory}
        text="Memories that an agent suggested. You keep or drop each one on the Memory page."
        action="Open Memory"
        to="/orbit/memory"
        search={{ tab: "facts" }}
      />
      <PageLinkSection
        title={`Skills to review (${skills})`}
        count={skills}
        text="Community skills wait for your review."
        action="Review pending skills"
        to="/orbit/library"
        search={{ tab: "skills", skillView: "pending" }}
      />
      <PageLinkSection
        title={`Telegram chats (${telegram})`}
        count={telegram}
        text="Telegram chats wait for you to allow them."
        action="Open Channels"
        to="/settings/connections"
        search={{ tab: "channels" }}
      />

      <QueryView query={extra} what="reply drafts">
        {(data) =>
          nothing && data[1].length === 0 && !data[2].drafting ? null : (
            <RepliesView data={[data[1], data[2]] as RepliesData} api={api} embedded />
          )
        }
      </QueryView>
      <details
        id="improvement-review"
        className="scroll-mt-4 rounded-(--surface-radius) border bg-card px-4 py-3"
        open={learningOpen}
        onToggle={(event) => setLearningOpen(event.currentTarget.open)}
      >
        <summary className="cursor-pointer text-sm font-medium">
          Learning &amp; improvements
          {improvementsWaiting > 0 ? ` · ${improvementsWaiting} to review` : ""}
        </summary>
        {learningOpen && (
          <>
            <QueryView query={improvements} what="improvements">
              {(items) => (
                <ImprovementsView
                  tasks={inbox.tasks}
                  learningAgents={agents}
                  items={items}
                  api={api}
                  onChanged={improvements.reload}
                />
              )}
            </QueryView>
            <div className="scroll-mt-4">
              <SkillChangesView />
            </div>
          </>
        )}
      </details>
    </>
  );
  return (
    <OrbitPage
      title={macDesktop ? "Inbox" : meta.label}
      description={macDesktop ? "Decisions, automatic retries and recent results." : DESCRIPTION}
      pageId={meta.id}
      tabs={tabs}
    >
      {macDesktop && hash && hash !== "improvement-review" && <span hidden data-inbox-review="" />}
      {macDesktop && inbox.status === "ready" && (
        <div className="flex flex-wrap items-center gap-2 text-sm tabular-nums">
          <span className="mr-auto text-muted-foreground">
            Primary machine · {inbox.decisions.later.length} snoozed
          </span>
          <TimelineButton inbox />
          <Link className="bt-action shrink-0" to="/orbit/work" search={{ tab: "runs" }}>
            <History aria-hidden size={14} />
            Run history
          </Link>
        </div>
      )}
      {inbox.status === "loading" ? <LoadState>Loading what needs you…</LoadState> : null}
      {inbox.status === "error" ? (
        <ErrorLine onRetry={inbox.reload}>
          {`Could not load what needs you. ${inbox.loadError ?? ""}`.trim()}
        </ErrorLine>
      ) : null}
      {!macDesktop && nothing ? (
        <EmptyState
          title="Nothing needs you"
          description="Board reviews, scheduled results and drafts appear here. Chat history stays in Chats."
        />
      ) : null}

      {!macDesktop && operations.length > 0 && (
        <Section title="Operations needing a decision">
          {operations.map((row) => (
            <OperationLink key={row.id} row={row} />
          ))}
        </Section>
      )}
      {macDesktop
        ? inbox.status === "ready" && (
            <DecisionQueue
              key={JSON.stringify([inbox.environmentId, hash === "improvement-review"])}
              forceUpdates={hash === "improvement-review"}
              updates={updateCount}
              rows={rows}
              inbox={inbox}
              pick={(task) => pickTask(task, "Review")}
            >
              {updates}
            </DecisionQueue>
          )
        : updates}

      {macDesktop && hash && hash !== "improvement-review" && (
        <BoardPage key={hash} inspectorOnly />
      )}
      {picked ? <InboxItemPanel item={picked} onClose={() => setPicked(null)} /> : null}
    </OrbitPage>
  );
}

function PageLinkSection({
  title,
  count,
  text,
  action,
  to,
  search,
}: {
  readonly title: string;
  readonly count: number;
  readonly text: string;
  readonly action: string;
  readonly to: "/orbit/memory" | "/orbit/library" | "/settings/connections" | "/orbit/work";
  readonly search: { readonly tab: string; readonly view?: string; readonly skillView?: "pending" };
}) {
  if (count === 0) return null;
  return (
    <Section title={title}>
      <Card className="flex flex-wrap items-center gap-3">
        <span className="min-w-0 flex-1 text-[length:var(--orbit-text-body)]">{text}</span>
        <Button size="orbit" variant="outline" render={<Link to={to} search={search as never} />}>
          {action}
        </Button>
      </Card>
    </Section>
  );
}

function TaskSection({
  title,
  tasks,
  agents,
  onPick,
}: {
  readonly title: string;
  readonly tasks: ReadonlyArray<Task>;
  readonly agents: ReadonlyArray<Agent>;
  readonly onPick: (task: Task) => void;
}) {
  const selected = useRouterState({ select: (state) => state.location.hash });
  if (tasks.length === 0) return null;
  return (
    <Section title={`${title} (${tasks.length})`}>
      <ul
        className={
          macDesktop
            ? "divide-y rounded-(--surface-radius) border bg-card px-4"
            : "flex flex-col gap-2"
        }
      >
        {tasks.map((task) => (
          <li key={task.id}>
            <button
              type="button"
              aria-current={selected === task.id || undefined}
              onClick={() => onPick(task)}
              className="w-full cursor-pointer rounded-lg px-2 text-left hover:bg-muted aria-current:bg-muted"
            >
              <Card
                className={
                  macDesktop
                    ? "flex flex-wrap items-center gap-x-4 gap-y-1 border-0 bg-transparent px-0 py-3 shadow-none"
                    : "flex flex-wrap items-center gap-x-3 gap-y-1"
                }
              >
                <span className="min-w-0 flex-1 break-words text-[length:var(--orbit-text-body)] font-semibold">
                  {task.title}
                </span>
                <span className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
                  {task.agentId === null ? "Not assigned" : agentName(agents, task.agentId)} ·{" "}
                  {ago(task.updatedAt, new Date())}
                </span>
                <span className="text-xs font-medium text-[var(--mac-accent,currentColor)]">
                  {task.state === "failed" ? "Inspect failure" : "Review"}
                </span>
              </Card>
            </button>
          </li>
        ))}
      </ul>
    </Section>
  );
}
