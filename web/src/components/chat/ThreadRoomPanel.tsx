import {WorkSyncStatus} from "../../orbit/helpers/workSync";
import {ProjectOperation} from "../../orbit/automations/ProjectOperation";
import { navigateGroup } from "../../lib/groupNavigation";
import {MacOverlap} from "./MacOverlap";
import ChatMarkdown from "../ChatMarkdown";
import { macDesktop, macHost } from "../../lib/macDefaults";
import { MacAssignment } from "./MacAssignment";
import {ReportSlot} from "../../orbit/overview/TaskWidget";
import {PluginTimeline} from "../../orbit/knowledge/PluginTimeline";
import {openActivity} from "../../orbit/overview/activity";
import {TeamReply} from "./ReplyDock";
import { useVoiceFeature } from "../../orbit/voice/features";
import { ProjectNarration } from "../../orbit/voice/ProjectNarration";
import { TeamBriefing } from "./TeamBriefing";
import { TeamReplay } from "./TeamReplay";
import { useVoiceActions, useVoiceTarget } from "../../orbit/voice/voiceActions";
import { managerColor } from "./agentIdentityColor";
import { RoomComposer, useRoomComposer } from "./RoomComposer";
import { AuthOrchestrationOperateScope, type EnvironmentId, type OrchestrationV2RunStatus, type ThreadId } from "@orbit/contracts";
import {useEnvironment} from "../../state/environments";
import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useTeamActivity, useTeamActivityData } from "./TeamActivity";
import { TeamLive } from "./TeamLive";
import { useLivePeople } from "./useLivePeople";
import { liveTalk, stepsOf } from "../../orbit/helpers/liveTalk";
import { useEnvironmentScope } from "../../state/session";
import { ReassignPortion } from "./ReassignPortion";
import { decisionText, phaseLabel } from "../../orbit/helpers/teamFlow";
import { AssignmentTrace } from "./AssignmentTrace";
import { threadFamilies } from "../../state/threads";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { replayTimeline, type RoomItem } from "../../orbit/helpers/goalRoomModel";
import {
  goalConversation,
  type RoomMessage,
  type RoomSource,
} from "../../orbit/helpers/goalRoomModel";
import { useGoalRoomItems } from "../../orbit/helpers/useGoalRoomItems";

const runLabels: Record<OrchestrationV2RunStatus, string> = {
  preparing: "Preparing",
  queued: "Queued",
  starting: "Starting",
  running: "Working",
  waiting: "Waiting for input",
  completed: "Completed",
  interrupted: "Interrupted",
  failed: "Run failed",
  cancelled: "Cancelled",
  rolled_back: "Rolled back",
};
/** How many agents of earlier requests the Live view keeps. */
const LIVE_EARLIER = 12;
interface ThreadRoomPanelProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

function ConversationView({
  environmentId,
  messages,
  chats,
  direct,
  readOnly = false,
}: {
  readonly direct?: { threadId: ThreadId; agentName: string } | undefined;
  readonly readOnly?: boolean;
  readonly chats: ReadonlyArray<{ threadId: ThreadId; agentName: string; color: string }>;
  readonly environmentId: EnvironmentId;
  readonly messages: ReadonlyArray<RoomMessage>;
}) {
  const composer = useRoomComposer({
    environmentId,
    roomId: chats[0]!.threadId,
    members: chats,
    messages,
    directRecipient: direct,
  });
  const ask=()=>{
    if(!direct||readOnly)return "Replies unavailable";
    if(composer.busy||composer.draft.pending||composer.draft.text)return "Finish the current draft first.";
    composer.setText("What changed in your assignment?");
    setReplying(true);
    return "Question drafted for "+direct.agentName+". Not sent.";
  };
  const [replying,setReplying]=useState(()=>!!composer.draft.pending);
  useVoiceActions(macDesktop&&direct&&!readOnly?[{phrases:["draft a question","draft a question for "+direct.agentName],run:ask}]:[]);
  useVoiceTarget(readOnly?null:JSON.stringify([replying,composer.draft.pending?.postId,composer.draft.recipientId]));
  useLayoutEffect(()=>{if(replying) inputRef.current?.focus()},[replying]);
  useVoiceActions(readOnly||direct?[]:chats.map(member=>({phrases:["reply to "+member.agentName],run:()=>{
    if(composer.busy||composer.draft.pending) return "Finish the pending message first.";
    composer.setRecipient(member.threadId);setReplying(true);return "Replying to "+member.agentName;
  }})));
  useVoiceActions(readOnly || replying ? [] : [{
    phrases: ["draft team reply"], prefix: "draft team reply",
    run: value => {
      if (composer.busy || composer.draft.pending) return "Finish the pending message first.";
      if (composer.draft.text) return "Finish the current draft first.";
      if (!value || value.length > 8000) return "Provide a message up to 8000 characters.";
      const target = direct ?? chats.find(c => c.threadId === composer.draft.recipientId);
      if (composer.draft.recipientId && !target) return "Check the recipient first.";
      composer.setText(value);
      setReplying(true);
      return "Draft for " + (target?.agentName ?? "everyone") + ". " + value;
    },
  }]);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLOListElement | null>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    if (follow.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [messages]);
  const scrollToLatest = useCallback((log: HTMLOListElement | null) => {
    list.current = log;
    follow.current = true;
    if (log) log.scrollTop = log.scrollHeight;
  }, []);
  const senderColors = new Map<string, string>(chats.map((chat) => [chat.threadId, chat.color]));
  const participant = (name: string, threadId: string | null) =>
    threadId === null ? (
      name
    ) : (
      <Link
        to="/$environmentId/$threadId"
        params={{ environmentId, threadId: threadId as ThreadId }}
        className="underline underline-offset-2 hover:text-foreground"
      >
        {name}
      </Link>
    );

  return (
    <section
      aria-label={direct ? `${direct.agentName} conversation` : "Group chat"}
      className="flex min-h-0 flex-1 flex-col overflow-hidden text-foreground"
    >
      <ol
        ref={scrollToLatest}
        onScroll={(event) => {
          const el = event.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
        aria-label={direct ? "Conversation history" : "Team conversation"}
        className="min-h-0 flex-1 space-y-[calc(var(--density-scale,1)*1rem)] overflow-y-auto p-4"
      >
        {messages.map((message) => (
          <li key={message.key} className={`flex items-start gap-2.5 ${senderColors.get(message.senderThreadId ?? "") ?? "[--agent-ink:var(--muted-foreground)]"}`}>
            <span
              aria-hidden="true"
              className="grid size-8 shrink-0 place-items-center rounded-full bg-[color-mix(in_srgb,var(--agent-ink)_16%,var(--background))] text-sm font-semibold text-[color:var(--agent-ink)]"
            >
              {message.from.slice(0, 1)}
            </span>
            <div className="min-w-0 flex-1">
              <div className="mb-1 flex flex-wrap items-baseline gap-x-2 text-[12px]">
                <strong className="text-[color:var(--agent-ink)]">{participant(message.from, message.senderThreadId)}</strong>
                <span className="text-muted-foreground">
                  to {participant(message.to, message.receiverThreadId)}
                </span>
                <time
                  dateTime={new Date(message.at).toISOString()}
                  className="ml-auto text-muted-foreground tabular-nums"
                >
                  {new Date(message.at).toLocaleTimeString([], {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </time>
                {!direct && !readOnly && message.kind === "said" && message.senderThreadId && chats.some((chat) => chat.threadId === message.senderThreadId) && (
                  <button
                    type="button"
                    aria-label={`Reply to ${message.from}`}
                    className="rounded text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:opacity-50"
                    disabled={composer.busy || composer.draft.pending !== null}
                    onClick={() => {
                      composer.setRecipient(message.senderThreadId as ThreadId);setReplying(true);
                      inputRef.current?.focus();
                    }}
                  >
                    Reply
                  </button>
                )}
              </div>
              {macDesktop ? <div className="team-response min-w-0 max-w-full rounded-xl border bg-card px-3.5 py-3 text-reading leading-relaxed [overflow-wrap:anywhere]">
                <ChatMarkdown text={message.text} cwd={undefined} environmentId={environmentId} parseRawHtml={false} renderInsights={false} headingLevelOffset={3}/>
              </div> : (<p className="w-fit whitespace-pre-wrap rounded-xl rounded-tl-sm bg-[color-mix(in_srgb,var(--agent-ink)_7%,var(--muted))] px-3.5 py-2.5 text-ui-lg leading-relaxed [overflow-wrap:anywhere]">
                {message.text}
              </p>)}
              {!!message.runs?.length && (
                <ul aria-label="Agent run status" className="mt-1.5 flex flex-wrap gap-x-2 gap-y-1 text-[11px]">
                  {message.runs.map((run) => (
                    <li
                      key={run.threadId}
                      className={`rounded-md border border-border px-1.5 py-0.5 ${run.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}
                    >
                      {participant(run.agentName, run.threadId)} · {runLabels[run.status]}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        ))}
      </ol>
      {readOnly && (
        <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">
          Read only · Replies are unavailable in this conversation.
        </p>
      )}
      {macDesktop&&direct&&!readOnly&&!replying&&<button className="self-start px-3 py-1 text-xs underline" onClick={ask}>Draft a question for {direct.agentName}</button>}
      {!readOnly && <TeamReply active={replying} setActive={setReplying} label={direct?.agentName ?? chats.find(c=>c.threadId===composer.draft.recipientId)?.agentName ?? "Everyone"}><RoomComposer inputRef={inputRef} {...composer} /></TeamReply>}
    </section>
  );
}

type Team = ReturnType<typeof useTeamActivityData>;

// EasyUI Chat's separate transcript and composer are bound to the selected
// assignment. Keep room posts keyed by post ID because projection and live
// items may each contain a copy of the same delivery.
function agentConversation(items: readonly RoomItem[], agent: string, threadId: ThreadId): RoomMessage[] {
  const messages = new Map<string, RoomMessage>();
  const ownerTurns = new Set(items.filter(item => item.roomPost && item.runId).map(item => item.runId));
  for (const item of items) {
    const text = item.roomPost?.text ?? item.text;
    if (!text?.trim()) continue;
    const agentSaid = item.type === "assistant_message";
    const key = item.roomPost?.postId ?? item.id;
    messages.set(key, {
      key, at: item.at, text, threadId,
      kind: agentSaid ? "said" : item.senderThreadId ? "assigned" : "owner",
      from: agentSaid ? agent : item.senderThreadId ? "Manager" : "You",
      to: agentSaid ? (ownerTurns.has(item.runId) ? "You" : "Manager") : agent,
      senderThreadId: agentSaid ? threadId : null,
      receiverThreadId: agentSaid ? null : threadId,
    });
  }
  return [...messages.values()].sort((a, b) => a.at - b.at);
}

function RemoteAssignment({remote}:{remote:NonNullable<Team["rows"][number]["remote"]>}) {
  const machine=useEnvironment(remote.environmentId);
  const navigate=useNavigate();
  const online=machine?.connection.phase==="connected";
  const name=machine?.label??remote.label;
  const status=[name,online?"Connected":"Last known state only. Reconnect to inspect.",remote.stoppedThere===false?"Stop pending on that machine.":""].filter(Boolean).join(". ");
  const params={environmentId:remote.environmentId,threadId:remote.threadId};
  useVoiceTarget(JSON.stringify([remote.environmentId,remote.threadId,online,remote.stoppedThere]));
  useVoiceActions([
    {phrases:["read assignment machine","where is this running"],run:()=>status},
    {phrases:["open remote chat","open remote assignment"],run:async()=>{
      if(!online)return status;
      await navigate({to:"/$environmentId/$threadId",params});
      return "Opened the assignment on "+name;
    }},
    {phrases:["inspect assignment machine"],run:async()=>{
      openActivity("",remote.environmentId);
      return "Activity. "+status;
    }},
  ]);
  return <div className="space-y-1 text-xs">
    <p role="status">{status}</p>
    <div className="flex flex-wrap gap-3 underline underline-offset-4">
      {online&&<Link to="/$environmentId/$threadId" params={params}>Open remote chat</Link>}
      <Link to="/settings/about" search={{tab:"diagnostics",machine:remote.environmentId}}>Inspect assignment machine</Link>
    </div>
  </div>;
}

function Room({ team }: { team: Team }) {
  const { managerId, ref: { environmentId } } = team;
  const [past, setPast] = useState(false);
  const host = useEnvironment(environmentId);
  const disconnected = !!host && host.connection.phase!=="connected";
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope) && !disconnected;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const showChat = !macDesktop || team.teamView === "Chat";
  const earlier = !!team.earlier?.length && (past || !team.rows.length ||
    (showChat && team.earlier.some(row => row.id === selectedId)));
  const isEmpty = !team.rows.length && !team.earlier?.length;
  const isLive = isEmpty || (macDesktop && team.teamView === "Live");
  // The Live view shows the whole chat, so the agents of earlier requests stay in it.
  const rows = useMemo(() => isLive ? [...team.rows, ...(team.earlier ?? []).filter(old => !team.rows.some(row => row.id === old.id)).slice(-LIVE_EARLIER)]
    : earlier ? team.earlier : team.rows, [isLive, earlier, team.rows, team.earlier]);
  const people = useLivePeople(environmentId, managerId, rows, team.rows);
  const selected = showChat ? rows.find(row => row.id === selectedId) : undefined;
  const openChat = (id: string | null) => {
    setSelectedId(id);
    if (macDesktop) team.setTeamView("Chat");
  };
  const assignmentReason = selected && team.goal?.portions.find(p=>p.assignmentId===selected.id && p.agentId===selected.agentId)?.routingReason;
  const portionIndex = selected && !earlier
    ? team.goal?.portions.findIndex(p => p.assignmentId === selected.id && p.agentId === selected.agentId &&
      ((selected.needsHelp && p.dispatchState === "needs_attention") || (p.dispatchState==="completed" && !!p.startedTaskId && !!p.lastRunId))) ?? -1
    : -1;
  const chats = useMemo(() => {
    const workers = rows.flatMap(row => row.threadId ? [{
      threadId: row.threadId, agentName: row.name, color: row.color, isManager: false, replySupported: row.replySupported,
    }] : []);
    return [
      { threadId: managerId, agentName: people.lead.kind === "bot" ? people.lead.name : "Manager", color: managerColor, isManager: true, replySupported: true },
      ...workers,
    ].filter((member, index, members) => members.findIndex(m => m.threadId === member.threadId) === index);
  }, [rows, managerId, people.lead.kind, people.lead.name]);
  const threadIds = chats.map(chat => chat.threadId);
  const memberKey = JSON.stringify(threadIds);
  useEffect(() => {
    const releases = (JSON.parse(memberKey) as ThreadId[]).map(id => threadFamilies.mount(appAtomRegistry, environmentId, id));
    return () => releases.forEach(release => release());
  }, [environmentId, memberKey]);
  const itemsByChat = useGoalRoomItems(environmentId, threadIds);
  const sources = useMemo((): RoomSource[] => chats.map((chat, index) => {
    const row = rows.find(candidate => candidate.threadId === chat.threadId);
    const portion = row && team.goal?.portions.find((p, i) => (p.assignmentId ?? String(i)) === row.id);
    const items = itemsByChat[index] ?? [];
    return { ...chat, items: portion ? items.map(item =>
      item.messageId?.startsWith("task-run-message:") && item.senderThreadId === managerId
        ? { ...item, text: portion.instructions || portion.title } : item
    ) : items };
  }), [chats, itemsByChat, rows, team.goal, managerId]);
  const messages = useMemo(() => goalConversation(sources), [sources]);
  const talk = useMemo(() => isLive ? liveTalk(sources, rows.map(row => ({
    id: row.threadId ?? row.id, title: row.title, startedAt: row.startedAt ?? (row.threadId ? row.updatedAt ?? undefined : undefined), endedAt: row.active ? null : row.updatedAt, result: row.result,
  }))) : [], [isLive, sources, rows]);
  const direct = chats.find(member => member.threadId === selected?.threadId);
  const selectedMessages = selected?.threadId ? agentConversation(sources.find(s => s.threadId === selected.threadId)?.items ?? [],
    selected.name, selected.threadId) : [];
  const replayEnabled = useVoiceFeature("replay");
  const briefingsEnabled = useVoiceFeature("briefings");
  const [replay, setReplay] = useState<{ keys: string[]; position: number } | null>(null);
  if ((!replayEnabled || !showChat) && replay) setReplay(null);
  useVoiceTarget(JSON.stringify([environmentId, managerId, selectedId, selected?.threadId, selected?.attempt, canOperate, !!replay, replayEnabled, briefingsEnabled]));
  const conversation = selected ? selectedMessages : messages;
  const history = replayEnabled ? replayTimeline(conversation,
    selected ? sources.filter(source => source.threadId === selected.threadId) : sources) : conversation;
  const startReplay = () => {
    setReplay({ keys: history.map(message => message.key), position: 0 });
    return "Read-only replay. " + history.length + " events.";
  };
  useVoiceActions(showChat && replayEnabled && !replay && history.length ? [{
    phrases: ["replay the handoff", "replay activity", "replay conversation"], run: startReplay,
  }, {
    phrases: ["read the latest handoff", "last handoff"], run: () => {
      const last = history.findLast(message => message.kind === "assigned");
      return last ? last.from + " to " + last.to + ". " + last.text : "No handoff recorded here.";
    },
  }] : []);
  if (replay) return <TeamReplay keys={replay.keys} initial={replay.position} messages={history}
    needsHelp={rows.filter(row => row.needsHelp).length} exit={() => setReplay(null)} />;
  return <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
    <ReportSlot slot="Chat details" machine={environmentId}/>
{macDesktop && !earlier && !showChat && !isLive && <WorkSyncStatus environmentId={environmentId} rows={rows}/>}
{team.schedulerNotice && <p role="status" className="border-b px-3 py-2 text-sm">{team.schedulerNotice}. <Link to="/settings/about" hash="internal-workers" search={{tab:"diagnostics",machine: environmentId}} className="underline">Open this machine’s workers</Link>.</p>}
    {macDesktop&&<MacOverlap environmentId={environmentId} chats={chats}/>}
    {macHost&&canOperate&&!isLive&&<PluginTimeline environment={environmentId} threads={[managerId,...threadIds]} />}
    {macDesktop && !!team.earlier?.length && !showChat && !isLive && <div onKeyDown={navigateGroup} className="team-scope" role="group" aria-label="Assignment period">
      <button type="button" aria-pressed={!earlier} disabled={!team.rows.length} onClick={() => setPast(false)}>Current · {team.rows.length}</button>
      <button type="button" aria-pressed={earlier} onClick={() => setPast(true)}>Earlier · {team.earlier.length}</button>
    </div>}
    {macDesktop&&canOperate&&team.project&&["Activity","Overview","Needs you"].includes(team.teamView)&&<ProjectOperation project={team.project} decisionsOnly={team.teamView==="Needs you"}/>}
    {!isEmpty && <AssignmentTrace manager={{threadId:managerId,goal:team.goal, earlier, request: earlier ? undefined : team.request}} view={team.teamView} setView={team.setTeamView} runs={team.runs} scheduler={team.scheduler} preferences={team.project && <ProjectNarration project={team.project} />} messages={replayEnabled ? history : []} inspect={key => setReplay({
      keys: history.map(message => message.key), position: history.findIndex(message => message.key === key),
    })} rows={isLive ? team.rows : rows} environmentId={environmentId} selected={selected?.id ?? null} onSelect={openChat} />}
    {isLive && <TeamLive lead={people.lead} team={people.team} lines={talk} onOpen={openChat} stepsOf={id => stepsOf(sources.find(source => source.threadId === id))}
      renderText={text => <ChatMarkdown text={text} cwd={undefined} environmentId={environmentId} parseRawHtml={false} renderInsights={false} headingLevelOffset={3}/>} />}
    {showChat && !isEmpty && (selectedId !== null && !selected && macDesktop ?
      <p role="status" className="p-4 text-sm">This assignment is unavailable. Select Chat for the team conversation.</p>
      : <>

    {selected && <header className="max-h-[40%] shrink-0 space-y-1 overflow-auto border-b border-border px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <h3 className="min-w-0 break-words text-ui-lg font-semibold">{selected.name} {selected.threadId ? "chat" : "assignment"}</h3>
        <span className="text-xs text-muted-foreground">{phaseLabel(selected)}</span>
      </div>
      {selected.needsHelp && <p className="team-action text-xs">{decisionText(selected)}</p>}
      <p className="text-xs text-muted-foreground">{selected.description || selected.title}</p>
      {assignmentReason && <p className="text-xs text-muted-foreground">{assignmentReason}</p>}
      {canOperate && team.goal?.status === "approved" && portionIndex >= 0 &&
        <ReassignPortion key={JSON.stringify(["replacement",selected.id,team.goal.updatedAt])} goal={team.goal} index={portionIndex} environmentId={environmentId} />}
      {selected.remote&&<RemoteAssignment remote={selected.remote}/>}
      {macDesktop&&<MacAssignment key={"inspector:"+selected.id} row={selected} environmentId={environmentId} manager={managerId} operate={canOperate}/>}
      {!macDesktop&&selected.native &&
        <Link to="/$environmentId/$threadId" params={{ environmentId, threadId: managerId }}
          className="text-xs underline underline-offset-2">Open parent</Link>}
    </header>}
    {selected?.result && !selectedMessages.some(m => m.kind === "said" && m.text.trim().startsWith(selected.result!.trim())) &&
      (macDesktop ? <div className="team-response max-h-60 overflow-auto px-4 py-3 text-sm"><ChatMarkdown text={selected.result} cwd={undefined} environmentId={environmentId} parseRawHtml={false} renderInsights={false}/></div> : <p className="max-h-36 overflow-auto whitespace-pre-wrap px-4 py-2 text-sm">{selected.result}</p>)}
    {history.length > 0 && (briefingsEnabled || replayEnabled) && <div className="flex items-start gap-2 overflow-auto border-b border-border px-4 py-2 text-xs text-muted-foreground">
      {briefingsEnabled && conversation.length > 0 && <TeamBriefing {...(!earlier && !selected && canOperate ? {environmentId, managerId} : {})} replayEnabled={replayEnabled} key={selected?.id ?? "group"} roomKey={JSON.stringify([environmentId, managerId, selected?.threadId])}
        messages={conversation} rows={rows} inspect={key => setReplay({
          keys: history.map(message => message.key), position: history.findIndex(message => message.key === key),
        })} />}
      {replayEnabled && <button type="button" className="hover:text-foreground" onClick={startReplay}>Replay conversation</button>}
    </div>}
    {(!selected || direct) && <ConversationView key={selected?.id ?? "group"} environmentId={environmentId}
      messages={selected ? selectedMessages : messages} chats={chats.filter(chat => chat.replySupported)}
      direct={direct} readOnly={!canOperate || Boolean(selected && !selected.replySupported)} />}
    </>)}
  </div>;
}

function StandaloneRoom(props: ThreadRoomPanelProps) {
  const team = useTeamActivityData(props.environmentId, props.threadId);
  return <Room key={macDesktop?JSON.stringify([team.ref.environmentId,team.ref.threadId,team.managerId,team.goal?.goalTaskId]):team.managerId} team={team} />;
}

export function ThreadRoomPanel(props: ThreadRoomPanelProps) {
  const team = useTeamActivity();
  return team ? <Room key={macDesktop?JSON.stringify([team.ref.environmentId,team.ref.threadId,team.managerId,team.goal?.goalTaskId]):team.managerId} team={team} /> : <StandaloneRoom {...props} />;
}
