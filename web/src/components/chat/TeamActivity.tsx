import { useMediaQuery } from "../../hooks/useMediaQuery";
import { visibleGoalProgress } from "@orbit/shared/goalProgress";
import { spokenWork, useTeamSync } from "./teamSync";
import type { TeamView } from "./AssignmentTrace";
import { useChatReceipts } from "../../orbit/knowledge/ChatRecall";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { replyActivity } from "./replyActivity";
import { messageRoutes } from "./messageRoutes";
import {macDesktop} from "../../lib/macDefaults";
import {openActivity} from "../../orbit/overview/activity";
import {ReplyProvider} from "./ReplyDock";

import { useWorkerSnapshot, workerAlerts } from "../../orbit/overview/useWorkerSnapshot";
import { useVoiceFeature } from "../../orbit/voice/features";
import { TeamNarrator } from "../../orbit/voice/TeamNarrator";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@orbit/contracts";
import { threadKey } from "@orbit/client-runtime/state/entities";
import { NetworkIcon } from "lucide-react";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useVoiceActions } from "../../orbit/voice/voiceActions";
import { teamFlow, phase, phaseLabel } from "../../orbit/helpers/teamFlow";
import { liveTeam, currentTeamStep, teamAssignments, teamSummary } from "../../orbit/helpers/teamActivity";
import { isUnstartedBotPlan } from "../../orbit/helpers/goalModel";
import { useGoalOfChat } from "../../orbit/helpers/useGoalOfChat";
import { useHiddenThreadKeys, useQuietThreadProjection, useQuietThreadShell, useQuietThreadShells } from "../../state/entities";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { threadFamilies } from "../../state/threads";
import { useRightPanelStore } from "../../rightPanelStore";

export function useTeamActivityData(environmentId: EnvironmentId, threadId: ThreadId, withRecall = false) {
  const [teamView, setTeamView] = useState<TeamView>("Overview");
  const { goal: found, goals, runs, runsError } = useGoalOfChat(environmentId, threadId);
  // A plan that waits is a card in the chat, and a dropped plan never had a team.
  const goal = found && isUnstartedBotPlan(found) ? null : found;
  const ref = useMemo(() => ({ environmentId, threadId }), [environmentId, threadId]);
  const shell = useQuietThreadShell(ref);
  const parentId = shell?.lineage.relationshipToParent === "subagent" ? shell.lineage.parentThreadId : null;
  const managerId = goal?.managerThreadId ?? parentId ?? threadId;
  useEffect(() => {
    if (managerId !== threadId) return threadFamilies.mount(appAtomRegistry, environmentId, managerId);
  }, [environmentId, managerId, threadId]);
  const projection = useQuietThreadProjection({ environmentId, threadId: managerId })?.projection;
  // The dock follows the manager. Message IDs always belong to the visible chat.
  const starter = useQuietThreadProjection(macDesktop && managerId !== threadId ? ref : null);
  const visible = managerId === threadId ? projection : starter?.projection;
  const primary = usePrimaryEnvironmentId();
  const replies = useMemo(() => macDesktop && visible ? replyActivity(visible) : undefined, [visible]);
  const lastRun = visible?.runs?.at(-1);
  const receipts = useChatReceipts(withRecall && macDesktop && primary===environmentId ? threadId : null,lastRun?.id,lastRun?.status);
  const routes = useMemo(() =>
    macDesktop && visible && runs && !runsError
      ? messageRoutes(visible, runs, goals) : null,
    [visible, runs, runsError, goals]);
  const managerRun = projection?.runs?.findLast(run => !run.queueHeld);
  const shells = useQuietThreadShells();
  const hidden = useHiddenThreadKeys();
  const starterSubagents = starter?.projection.subagents;
  const { rows, earlier } = useMemo(() => {
    const localShells = shells.filter(s => s.environmentId === environmentId);
    const flow = macDesktop
      ? teamFlow(goal, runs ?? [], managerId, projection?.subagents ?? [],
          goal && threadId !== managerId && (!goal.starterThreadId || goal.starterThreadId === threadId)
            ? starterSubagents ?? [] : [], localShells, managerRun)
      : { rows: teamAssignments(goal, runs ?? [], projection?.subagents ?? [], localShells), earlier: [] };
    const visible = (row: (typeof flow.rows)[number]) => row.remote
      ? !hidden.has(threadKey({environmentId:row.remote.environmentId,threadId:row.remote.threadId}))
      : !row.threadId || !hidden.has(threadKey({ environmentId, threadId: row.threadId }));
    return { rows: flow.rows.filter(visible), earlier: flow.earlier.filter(visible) };
  }, [hidden, goal, runs, managerRun, projection?.subagents, starterSubagents, shells, environmentId, managerId, threadId]);
  useTeamSync(environmentId, rows, !!runsError || (goal?.status === "approved" && goal.portions.some((p) => p.dispatchState !== "completed" || !p.notified)));
  const scheduler = useWorkerSnapshot(rows.some(row => row.status === "Queued") ? environmentId : null);
  const schedulerNotice = runsError ? "Assignment history unavailable. Activity may be out of date." : scheduler.failed ? "Scheduler status unavailable. Check Activity." : workerAlerts(scheduler.rows?.filter(worker => worker.id === "goal-assignments") ?? null)[0];
  const own = rows.find(row => row.threadId === threadId);
  const current = own ? [own] : rows;
  const request = useMemo(() => {
    if (!macDesktop || !visible) return;
    const batch = new Set(rows.filter(r => r.originThread === threadId && r.batchId).map(r => r.batchId));
    if (batch.size !== 1) return;
    const run = visible.runs?.find(r => batch.has(r.id));
    return run && visible.messages?.find(m => m.id === run.userMessageId &&
      m.role === "user" && m.createdBy === "user")?.text.trim();
  }, [rows, threadId, visible]);
  return {
    ref, managerId, rows, earlier, request, goal, routes, receipts, replies, runs, teamView, setTeamView, scheduler, schedulerNotice, project: shell?.projectId ? JSON.stringify([environmentId, shell.projectId]) : null, step: currentTeamStep(current),
    working: current.some(row => phase(row) === "Working"),
    needsHelp: current.some(row => row.needsHelp && (!macDesktop || row.decision !== "recovery")),
    decision: current.find(row => row.needsHelp && row.decision !== "recovery"),
  };
}

type TeamActivity = ReturnType<typeof useTeamActivityData>;
const TeamContext = createContext<TeamActivity | null>(null);
export const useTeamActivity = () => useContext(TeamContext);

export function TeamActivityProvider({ thread, desktop, children }: {
  thread: ScopedThreadRef; desktop: boolean; children: ReactNode;
}) {
  const activity = useTeamActivityData(thread.environmentId, thread.threadId, true);
  const summary = teamSummary(activity.rows);
  useVoiceActions(macDesktop ? [{
    phrases:["which agents are currently working","which agents are working","what is taking the longest","what's taking the longest","read team progress","summarize team activity"],
    run:()=>[activity.schedulerNotice, (macDesktop?visibleGoalProgress(activity.goal,activity.rows)?.statusLine:undefined)??spokenWork(activity.rows)].filter(Boolean).join(". "),
  }] : []);
  useVoiceActions([{phrases:["read recalled notes","read memory citations"],run:()=>{
    const notes=activity.receipts && [...activity.receipts.values()].at(-1);
    return notes?.map(n=>n.marker+". "+n.title+". "+(n.cited?"Supplied and cited":n.supplied?"Supplied without citation":"Recalled only")).join(". ") || "No recalled notes in this chat.";
  }}]);
  useVoiceActions([{phrases:["read team dock","read current step"],run:()=>{
    const live = liveTeam(activity.rows);
    return live.length ? [activity.schedulerNotice, currentTeamStep(live), teamSummary(live)].filter(Boolean).join(". ") : "No unfinished assignments in this chat.";
  }}]);

  useVoiceActions([{phrases:["show processes","open process finder","show all processes"],run:async()=>{
    openActivity("processes",thread.environmentId);
    return "Processes on this chat’s machine. Say read processes.";
  }},{phrases:["show workers","open workers","open internal workers","show internal workers"],run:async()=>{
    openActivity("internal-workers",thread.environmentId);
    return "Workers for this chat’s machine. Say read workers.";
  }}, {phrases:["show plugin activity","show plugin operations"],run:async()=>{
    openActivity("plugin-activity",thread.environmentId);
    return "Plugin operations for this chat’s machine. Say read plugin activity.";
  }}]);
  useVoiceActions([{
    phrases: ["who is waiting", "show me who's waiting", "show me who is waiting", "show blockers", "what is queued"],
    run: () => {
      const waiting = activity.rows.filter(row => row.status === "Queued" || row.needsHelp || row.queueNote || row.status.startsWith("Waiting"));
      if (!waiting.length) return "No waiting assignments in this chat.";
      if (macDesktop) activity.setTeamView("Overview");
      useRightPanelStore.getState().open(activity.ref, "room");
      return [activity.schedulerNotice, ...waiting.map(row => [row.name, row.title, row.queueNote ?? row.status,
        row.needsHelp ? row.description : ""].filter(Boolean).join(". "))].filter(Boolean).join(". ");
    },
  }, {
    phrases: ["show the plan","show plan","open plan panel"],
    available:()=>macDesktop&&!document.querySelector('nav[aria-label="Assignment handoffs"]'),
    run:()=>{if(!activity.rows.length)return "This chat has no assignments.";
      activity.setTeamView("Overview");
      useRightPanelStore.getState().open(activity.ref,"room");return summary}
  },{
    phrases: macDesktop ? ["show team activity","open team activity","open team progress"] : [],
    run: () => {
      activity.setTeamView("Activity");
      useRightPanelStore.getState().open(activity.ref,"room");
      return (macDesktop?visibleGoalProgress(activity.goal,activity.rows)?.statusLine:undefined)??spokenWork(activity.rows);
    },
  }, {
    phrases: [...(macDesktop?["show delegation map","show agent map","open team board","show team board","show agent board"]:["show team activity"]),"show the team", "show assignments", "who is working", "what is the team doing"],
    run: () => {
      if (!activity.rows.length) return "This chat has no assignments.";
      if (macDesktop) activity.setTeamView("Overview");
      useRightPanelStore.getState().open(activity.ref, "room");
      return [summary, activity.schedulerNotice ?? "", ...activity.rows.map(row => [row.name, row.title, row.queueNote ?? row.status].join(", "))].join(". ");
    },
  }]);
  const wide = useMediaQuery("(min-width: 1100px)");
  const automatic = useVoiceFeature("panel");
  // The bot shows its work in the chat list and in the dock, so its panel opens only when the owner asks.
  const hasLiveWork = automatic && !activity.goal?.managerAgentId.startsWith("bot:") && activity.rows.some(row => row.active || row.needsHelp || row.status === "Queued");
  useEffect(() => {
    if (!desktop || !hasLiveWork || (macDesktop && !wide)) return;
    const store = useRightPanelStore.getState();
    // An explicit close or an already selected panel wins over a live handoff.
    if (store.getUserActionRevision(thread) === 0) {
      store.openProactive(thread, { id: "room", kind: "room" }, 0);
    }
  }, [desktop, wide, hasLiveWork, thread.environmentId, thread.threadId]);
  return <TeamContext.Provider value={activity}><TeamNarrator project={activity.project} key={threadKey(thread)} rows={activity.rows} /><ReplyProvider desktop={desktop}>{children}</ReplyProvider></TeamContext.Provider>;
}

export function TeamDock() {
  const team = useTeamActivity();
  if (!team) return null;
  const live = liveTeam(team.rows);
  if (!live.length) return null;
  const next = live.find(row => row.needsHelp || row.approval);
  const step = next ? next.name + " · " + phaseLabel(next) : team.schedulerNotice ?? currentTeamStep(live) ?? live[0]!.title;
  const summary = macDesktop ? visibleGoalProgress(team.goal,team.rows)?.summary ?? teamSummary(team.rows) : teamSummary(live);
  return <button type="button" className="flex w-full min-w-0 items-center gap-2 rounded-lg px-3 py-1.5 text-xs hover:bg-muted focus-visible:outline-ring"
    onClick={() => { if (macDesktop) team.setTeamView(next ? "Needs you" : "Overview"); useRightPanelStore.getState().open(team.ref, "room"); }}
    title={step} aria-label={(macDesktop ? "Open team board. " : "Open team activity. ") + step + ". " + summary}>
    <NetworkIcon aria-hidden className="size-3.5 shrink-0"/>
    {macDesktop && <span className="shrink-0 font-medium">Team board</span>}
    <span className="min-w-0 flex-1 truncate text-left">{step}</span>
    <span className="max-w-[46%] truncate text-muted-foreground tabular-nums">{summary}</span>
  </button>;
}

export function TeamActivityButton() {
  const team = useTeamActivity();
  if (!team || (!team.rows.length && !team.earlier?.length) || liveTeam(team.rows).length) return null;
  return <button type="button" onClick={() => { if (macDesktop) team.setTeamView("Overview"); useRightPanelStore.getState().open(team.ref, "room"); }}
    aria-label={macDesktop ? "Open team board" : "Open team activity"} title={team.step ?? "View team activity"}
    className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium hover:bg-muted focus-visible:outline-ring">
    <NetworkIcon aria-hidden className="size-3.5 shrink-0" />{macDesktop && <span>Team board</span>}<span data-team-summary="" className="max-w-48 truncate">{team.schedulerNotice ?? (macDesktop ? visibleGoalProgress(team.goal,team.rows)?.summary : null) ?? teamSummary(team.rows)}</span>
  </button>;
}
