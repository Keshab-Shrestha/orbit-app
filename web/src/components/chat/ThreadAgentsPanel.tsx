import {macDesktop} from "../../lib/macDefaults";
import { MessageSquareIcon, UsersRound } from "lucide-react";
import { portionColors } from "./agentIdentityColor";
import type { EnvironmentId, ThreadId } from "@orbit/contracts";
import { type PortionState, stateOfStatus } from "@orbit/shared/projectDelivery";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";

import { useOrbitQuery } from "../../orbit/api";
import { agentsView, tasksWithRunStates } from "../../orbit/helpers/agentsPanelModel";
import { GoalPanel } from "../../orbit/helpers/GoalPanel";
import { useGoalOfChat } from "../../orbit/helpers/useGoalOfChat";
import { StatusDot } from "../../orbit/ui";
import { useThreadShells } from "../../state/entities";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

// ADR-143. The agents that work on this chat's goal, with their state and a link to each chat. It shows in the manager's chat and in a worker's chat.

interface ThreadAgentsPanelProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export function ThreadAgentsPanel({ environmentId, threadId }: ThreadAgentsPanelProps) {
  const navigate = useNavigate();
  const { goals, runs, goal } = useGoalOfChat(environmentId, threadId);
  const board = useOrbitQuery(["tasks"], (api) => api.tasks.list());
  const tasks = board.data ?? [];
  const shells = useThreadShells();
  // The Board task of an agent run stays "queued" after the run ends, so each row shows the state of the run chat when the window holds it.
  const chatStates = useMemo(() => {
    const states = new Map<string, PortionState>();
    for (const link of runs ?? []) {
      const shell = shells.find((candidate) => candidate.id === link.threadId);
      if (shell !== undefined) states.set(link.threadId, stateOfStatus(shell.source.status, shell.hasPendingApprovals || shell.hasPendingUserInput));
    }
    return states;
  }, [runs, shells]);
  const liveTasks = useMemo(() => tasksWithRunStates(tasks, runs ?? [], chatStates), [tasks, runs, chatStates]);
  const view = useMemo(
    () =>
      agentsView({
        goals,
        runs: runs ?? [],
        tasks: liveTasks,
        threadId,
        goalTitleOf: (goalTaskId) => tasks.find((task) => task.id === goalTaskId)?.title ?? "Goal",
        starter: goal,
        chatStates,
      }),
    [goals, runs, liveTasks, tasks, threadId, goal, chatStates],
  );
  if (view === null) return null;

  const colors = portionColors(goal?.portions ?? []);
  const agents = view.rows.map((row, index) => ({ row, color: colors[index]! }))
    .filter(({ row }) => !goal || goal.status !== "proposed" || row.threadId !== null);
  const open = (target: string) =>
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId: target as ThreadId } });

  return (
    <ThreadDetailsSection headingId="thread-details-agents-heading" title="Agents" icon={UsersRound}>
      <div className="flex flex-col gap-1 px-1">
        {goal ? (
          <Link to="/orbit/work" search={{ tab: "board", view: "goals" }} hash={goal.goalTaskId}
            aria-label={macDesktop ? `Review ${view.goalTitle}` : `Open ${view.goalTitle} on the Board`}
            className="rounded px-1.5 py-1 text-xs font-semibold text-foreground underline decoration-border underline-offset-4 hover:decoration-current">
            {view.goalTitle} ↗
          </Link>
        ) : <p className="truncate px-1.5 text-2xs text-muted-foreground">{view.goalTitle}</p>}
        {goal !== null ? <GoalPanel goal={goal} tasks={liveTasks} /> : null}
        {view.managerThreadId !== null ? (
          <button
            type="button"
            onClick={() => open(view.managerThreadId!)}
            className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs text-foreground/85 hover:bg-accent/50"
          >
            <MessageSquareIcon aria-hidden className="size-3 shrink-0" />
            Open the manager chat
          </button>
        ) : null}
        {agents.length > 0 && <ul aria-label="Agents of this goal" className="flex flex-col divide-y divide-border/50 rounded-lg border border-border/60 bg-background/40">
          {agents.map(({ row, color }, index) => (
            <li key={index} className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-xs">
              <span aria-hidden className={`grid size-7 shrink-0 place-items-center rounded-full bg-[color-mix(in_srgb,var(--agent-ink)_14%,var(--background))] font-semibold text-[color:var(--agent-ink)] ${color}`}>{row.agentName.slice(0, 1)}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-foreground/85">{row.agentName}</span>
                <span className="block truncate text-2xs text-muted-foreground">{row.title}</span>
              </span>
              <StatusDot tone={row.state.tone} label={row.state.label} />
              {row.threadId !== null ? (
                <button
                  type="button"
                  aria-label={`Open chat of ${row.agentName}`}
                  onClick={() => open(row.threadId!)}
                  className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                >
                  <MessageSquareIcon aria-hidden className="size-3.5" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>}
      </div>
    </ThreadDetailsSection>
  );
}
