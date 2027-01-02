import { navigateGroup } from "../../lib/groupNavigation";
import { threadReference } from "./orbitReferences";
import { TeamProgress } from "./TeamProgress";
import { decisionGroups, decisionText } from "../../orbit/helpers/teamFlow";
import { TeamBoard } from "./TeamBoard";
import {MacCapacity} from "./MacAssignment";
import {macDesktop} from "../../lib/macDefaults";
import { useAliases } from "../../orbit/voice/agentAliases";
import type { RoomMessage } from "../../orbit/helpers/goalRoomModel";
import { useVoiceActions, useVoiceTarget } from "../../orbit/voice/voiceActions";
// Adapted from EasyUI Dependency Trace and AI Agent Activity (MIT).
// Connections follow the order of the manager's assignments; selecting a node
// opens its conversation. Native buttons also expose the trace to keyboards.
import { ArrowUpRight, Check, Circle, CornerDownRight, GitBranch, Pause } from "lucide-react";
import type { EnvironmentId } from "@orbit/contracts";
import * as DateTime from "effect/DateTime";
import { useThreadUpdatedAt } from "../../state/entities";
import { formatAgo } from "../../orbit/overview/format";
import { tickTextContent } from "../../lib/tickTextContent";
import type { TeamAssignment } from "../../orbit/helpers/teamActivity";

function ActivityTime({ row, environmentId }: { row: TeamAssignment; environmentId: EnvironmentId }) {
  const updated = useThreadUpdatedAt(row.active && row.threadId && !row.remote ? { environmentId, threadId: row.threadId } : null);
  const at = updated && (!row.updatedAt || DateTime.toEpochMillis(updated) > Date.parse(row.updatedAt))
    ? DateTime.formatIso(updated) : row.updatedAt;
  if (!at) return null;
  return <time dateTime={at} title={at} className="whitespace-nowrap text-xs text-muted-foreground"
    ref={tickTextContent(now => "Last update " + formatAgo(at, new Date(now)), true)} />;
}

export type TeamView = "Live" | "Overview" | "Flow" | "Activity" | "Chat" | "Needs you";
export function AssignmentTrace({ manager, view, setView, runs, scheduler, rows, environmentId, selected, onSelect, messages, inspect, preferences }: {
  manager?: import("./TeamBoard").Manager | undefined;
  view: TeamView;
  setView: (view: TeamView) => void;
  runs: readonly import("@orbit/contracts").TaskRun[] | undefined;
  scheduler?: ReturnType<typeof import("../../orbit/overview/useWorkerSnapshot").useWorkerSnapshot>;
  preferences: React.ReactNode;
  messages: readonly RoomMessage[];
  inspect: (key: string) => void;
  rows: readonly TeamAssignment[]; environmentId: EnvironmentId;
  selected: string | null; onSelect: (id: string | null) => void;
}) {
  const { aliases } = useAliases(environmentId);
  const waiting=rows.filter(r=>r.needsHelp||r.approval);
  const groups = decisionGroups(waiting, manager?.earlier ? null : manager?.goal);
  const views = macDesktop ? (["Live", "Overview", "Activity", "Needs you"] as const) : (["Overview", "Flow", "Activity"] as const);
  const chat = macDesktop && (view === "Chat" || view === "Live");
  const board = macDesktop && view === "Overview";
  const ordered = view==="Needs you"?waiting:view === "Activity"
    ? rows.toSorted((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
    : rows;
  useVoiceTarget(JSON.stringify([environmentId,selected,view,ordered.map(row=>[row.id,row.threadId,row.attempt,row.status])]));
  const active = rows.find(row => row.id === selected);
  const describe = (item: RoomMessage) => item.from + " → " + item.to + " · " + item.text.slice(0, 140);
  const changes = messages.slice(-3).map(describe);
  const visibleViews=views.filter(v=>v!=="Needs you"||(macDesktop&&(waiting.length||view===v)));
  useVoiceActions([
    ...(macDesktop?[{phrases:["show agents in this plan"],run:()=>{setView("Overview");return "Agents"}},
      {phrases:["read pending decisions"],run:()=>{setView("Needs you");return groups.map(({members,detail})=>members.length>1 ? members.length+" assignments. "+detail : members[0]!.name+". "+members[0]!.title+". "+decisionText(members[0]!)).join(". ")||"All caught up"}}]:[]),
    ...(macDesktop?[{phrases:["show the plan","show plan","open plan panel"],run:()=>{setView("Overview");return "Team board"}}]:[]),
    { phrases: ["what changed", "read activity"], run: () => {
      setView("Activity");
      return changes.join(". ") || "No conversation events yet.";
    } },
    { phrases: ["why is this queued", "why is this waiting", "what is blocking this"], run: () =>
      active ? active.queueNote ?? (active.needsHelp ? active.description : active.status) : "Select an assignment first." },
    { phrases: ["read assignment history", "who worked on this"], run: () => active ?
      [...(active.history ?? []), active.origin, active.name + ". " + active.status].filter(Boolean).join(". ") :
      "Select an assignment first." },
    { phrases: ["show details", "read assignment"], run: () => active ?
      [active.name, active.title, active.status, active.queueNote, active.origin, active.description, active.updatedAt].filter(Boolean).join(". ") :
      "Say show assignment followed by its number." },
    { phrases: ["read the result", "read assignment result"], run: () => active ?
      active.result || "No result recorded for " + active.name : "Select an assignment first." },
    ...(macDesktop?[]:[{ phrases: ["pause this assignment", "pause this worker"], run: () => active ?
      "Pause is unavailable for " + active.name + ". " + active.status + ". No work was stopped." :
      "Select an assignment first." }]),
    { phrases: ["who depends on this", "show dependencies"], run: () => {
      setView(macDesktop ? "Overview" : "Flow");
      const row = rows.find(candidate => candidate.id === selected);
      if (!row) return "Select an assignment first.";
      const dependents = rows.filter(candidate => candidate.prerequisiteIds?.includes(row.id));
      return dependents.length ? dependents.map(candidate => candidate.name + ". " + candidate.title).join(". ") : "No recorded dependents.";
    } },
    ...visibleViews.map(name => ({ phrases: ["show " + name, ...(name === "Activity" ? [] : ["show team " + name])], run: () => {
      setView(name);
      return name;
    } })),
    ...ordered.map((row, index) => ({
      phrases: [...(macDesktop?["open "+row.name+" chat","open the "+row.name+" agent","open "+row.name+" agent"]:[]),"show " + row.name, "show assignment " + (index + 1), "show " + row.title,
        ...(row.agentId && aliases.has(row.agentId) ? ["show " + aliases.get(row.agentId)] : [])],
      run: () => {
        onSelect(row.id);
        return [row.name, row.title, row.status, row.queueNote, row.origin, row.prerequisites?.length ? "After " + row.prerequisites.join(", ") : ""].filter(Boolean).join(". ");
      },
    })),
    { phrases: ["show team chat", "open team chat"], run: () => { onSelect(null); return "Team chat"; } },
  ]);
  return <nav onKeyDown={navigateGroup} aria-label="Assignment handoffs" className={macDesktop
    ? chat ? "shrink-0 border-b border-border px-3 py-2" : "min-h-0 flex-1 overflow-auto p-3"
    : "max-h-[45%] shrink-0 overflow-y-auto border-b border-border p-3"}>
    {(!macDesktop || board) && <div className="mb-2 flex items-center justify-between gap-2 px-1">
      <h3 className="inline-flex items-center gap-2 text-sm font-semibold"><GitBranch aria-hidden className="size-4" />{board ? "Delegation map" : "Manager"}</h3>
      {!macDesktop && <button type="button" aria-pressed={selected === null} className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted focus-visible:outline-ring"
        onClick={() => onSelect(null)}>Team chat</button>}
    </div>}
    <div role="group" aria-label="Assignment view" className={"flex flex-wrap gap-1" + (chat ? "" : " mb-2")}>
      {visibleViews.map(name => <button key={name} type="button" aria-pressed={view === name}
        className="rounded-md px-2 py-1 text-sm text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground hover:bg-muted focus-visible:outline-ring"
        onClick={() => setView(name)}>{macDesktop&&name==="Overview"?"Board":name==="Needs you"?"Review "+groups.length:name}</button>)}
      {macDesktop && <button type="button" aria-pressed={view === "Chat"}
        className="rounded-md px-2 py-1 text-sm text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground hover:bg-muted focus-visible:outline-ring"
        onClick={() => onSelect(null)}>Chat</button>}
    </div>
    {macDesktop && (view === "Activity" || view === "Needs you") && ordered.length > 0 &&
      <TeamProgress goal={manager?.goal} managerId={manager?.threadId} key={view + String(manager?.earlier)} earlier={manager?.earlier ?? false} decisions={view === "Needs you"}
        rows={ordered} environmentId={environmentId} onSelect={onSelect} Time={ActivityTime} />}
    {macDesktop && view === "Activity" && !manager?.earlier && <MacCapacity environmentId={environmentId} rows={rows} scheduler={scheduler}/>}
    {view==="Needs you"&&!waiting.length&&<p className="p-2 text-xs">All caught up</p>}
    {view === "Activity" && preferences}
    {!macDesktop && view === "Activity" && <p className="px-1 text-sm text-muted-foreground">Latest update per assignment</p>}
    {board && <TeamBoard manager={manager} rows={rows} runs={runs} environmentId={environmentId} selected={selected} onSelect={onSelect} Time={ActivityTime} />}
    {!macDesktop&&!chat&&!board&&<ul onKeyDown={event => {
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
      const index = buttons.findIndex(button => button === event.target);
      if (index < 0) return;
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
        index + (event.key === "ArrowDown" ? 1 : -1);
      buttons[next]?.focus();
    }} className={!macDesktop&&view === "Flow" ? "ml-3 border-l border-border pl-3" : ""}>
      {ordered.map((row, index) => <li key={row.id} className="relative py-1">
        {!macDesktop&&view === "Flow" && <span aria-hidden className="absolute top-1/2 -left-3 h-px w-3 bg-border" />}
        <button type="button"
          {...threadReference(row.remote ?? (row.threadId ? {threadId: row.threadId, environmentId} : null))}
          aria-pressed={row.id === selected} onClick={() => onSelect(row.id)}
          className={`group grid w-full min-w-0 gap-1 rounded-lg border border-border/75 bg-background p-2.5 text-left hover:bg-muted/60 focus-visible:outline-ring aria-pressed:border-[var(--agent-ink)] aria-pressed:bg-muted/40 ${row.color}`}>
          <span className="flex items-center gap-2 text-sm font-semibold">
            <span aria-hidden className="text-xs tabular-nums text-muted-foreground">{index + 1}</span><span className="truncate">{row.name}</span><ArrowUpRight aria-hidden className="ml-auto size-3 text-muted-foreground" />
          </span>
          {row.title !== row.name && <span className="break-words text-xs">{row.title}</span>}
          {!macDesktop&&view === "Flow" && !row.prerequisites?.length && <span className="text-xs text-muted-foreground">From manager</span>}
          {!!row.prerequisites?.length && !row.status.startsWith("Waiting for") &&
            <span className="flex items-baseline gap-1 text-xs text-muted-foreground">
              <CornerDownRight aria-hidden className="size-3 shrink-0 self-start" />
              After {row.prerequisites.join(", ")}
            </span>}
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              {row.needsHelp ? <Pause className="size-3" /> : row.status === "Result returned" ? <Check className="size-3" /> :
                <Circle className={`size-2 ${row.active ? "fill-current text-[color:var(--agent-ink)]" : ""}`} />}
              {row.stop ?? row.status}
            </span>
            <ActivityTime row={row} environmentId={environmentId} />
          </span>
          {row.queueNote && <span className="text-xs text-muted-foreground">{row.queueNote}</span>}
          {row.origin && <span className="break-words text-xs text-muted-foreground">{row.origin}</span>}
          {view === "Activity" && row.history?.map((entry, i) =>
            <span key={i} className="break-words text-xs text-muted-foreground">Previously · {entry}</span>)}
        </button>
      </li>)}
    </ul>}
    {!macDesktop && view === "Activity" && messages.length > 0 && <details className="px-1 py-2 text-sm" open>
      <summary>Conversation history · {messages.length}</summary>
      <ol>{messages.slice().reverse().map(item => <li key={item.key}>
        <button type="button" className="w-full rounded p-2 text-left hover:bg-muted [overflow-wrap:anywhere]"
          onClick={() => inspect(item.key)}>
          <time className="block text-xs text-muted-foreground">{new Date(item.at).toLocaleString()}</time>
          {describe(item)}
        </button>
      </li>)}</ol>
    </details>}
  </nav>;
}
