import * as DateTime from "effect/DateTime";
import { threadReference } from "./orbitReferences";
import { TeamIndicators } from "./TeamIndicators";
import { decisionText, failureText, phase, phaseLabel, type Phase } from "../../orbit/helpers/teamFlow";
import { Bot, CircleCheck, CirclePause, CircleAlert, CircleX, Clock3, LoaderCircle, UserRound } from "lucide-react";
import { HandoffCanvas } from "./HandoffCanvas";
import {macDesktop} from "../../lib/macDefaults";
import {lastReport} from "../../orbit/setup/assignments";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@orbit/client-runtime/environment";
import type { EnvironmentId, TaskRun, ThreadId } from "@orbit/contracts";
import * as Atom from "effect/reactivity/Atom";
import { useOrbitQuery, type OrbitApi } from "../../orbit/api";
import { usePrimaryEnvironmentId } from "../../state/environments";
import "./teamMap.css";
import { Sparkles } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode, type ComponentType } from "react";
import {
  assignmentActivity,
  boardCard,
  quietMinutes,
  delegationParents,
} from "../../orbit/helpers/assignmentBoard";
import type { TeamAssignment } from "../../orbit/helpers/teamActivity";
import { useVoiceActions } from "../../orbit/voice/voiceActions";
import { environmentThreadDetails } from "../../state/threads";

const statusIcons = {
  Working: LoaderCircle, Waiting: Clock3, Done: CircleCheck, Review: CircleAlert, Stopped: CirclePause, Failed: CircleX,
};

const loadAgents = (api: OrbitApi) => api.agents.list();
export type Manager = {
  earlier?: boolean;
  request?: string | undefined;
  threadId: ThreadId;
  goal: import("@orbit/contracts").Goal | null;
};

export function TeamBoard({
  manager,
  rows,
  runs,
  environmentId,
  selected,
  onSelect,
  Time,
}: {
  manager?: Manager | undefined;
  rows: readonly TeamAssignment[];
  runs: readonly TaskRun[] | undefined;
  environmentId: EnvironmentId;
  selected: string | null;
  onSelect: (id: string) => void;
  Time: ComponentType<{ row: TeamAssignment; environmentId: EnvironmentId }>;
}) {
  // The room already owns the subscriptions. Read only the visible events, while the board is open.
  const lead = runs
    ?.filter(
      (run) =>
        run.threadId === manager?.threadId &&
        (!manager?.goal || run.taskId === manager.goal.goalTaskId),
    )
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
  const agents = useOrbitQuery(["agents"], loadAgents);
  const primary = usePrimaryEnvironmentId();
  const managerId = manager?.goal?.managerAgentId ?? lead?.agentId;
  const rosterName =
    primary === environmentId && managerId
      ? agents.data?.find((a) => a.id === managerId)?.name
      : null;
  const continuing = rows.some(row => row.threadId === manager?.threadId && row.batchId);
  const coordinator = continuing ? "Main chat" :
    lead?.routing?.name || rosterName || (manager?.goal ? (managerId?.startsWith("bot:") ? "Project bot" : "Manager") : "Main chat");
  const key = JSON.stringify([
    ...rows.map((row) => (row.remote ? null : row.threadId)),
    lead?.threadId ?? null,
  ]);
  const atom = boardAtom(environmentId)(key);
  const {items,reports} = useAtomValue(atom);
  const cards = useMemo(() => rows.map((row, index) => ({
    ...boardCard(row, runs ?? [], items[index] ?? []),
    index,
  })), [rows,runs,items]);
  const leadSkills = continuing ? [] : assignmentActivity(lead, runs ?? [], items[rows.length] ?? []).skills;
  const parents = useMemo(() => delegationParents(rows, continuing ? undefined : manager?.threadId), [rows,continuing,manager?.threadId]);
  const from = (index: number) => {
    const parent = parents[index];
    if (parent != null) return rows[parent]!.name;
    return rows[index]?.originThread && rows[index]?.originThread !== manager?.threadId ? "Main chat" : coordinator;
  };
  const [focused, setFocused] = useState<Phase | null>(null);
  const highlight = rows.some(row => phase(row) === focused) ? focused : null;
  const [now, setNow] = useState(() => Date.now());
  const working = macDesktop && cards.some(c => c.lane === "Working");
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, [working]);
  const quiet = cards.flatMap(({row, lane,index}) => {
    if (!macDesktop || lane !== "Working") return [];
    let latest = Date.parse(row.updatedAt ?? row.startedAt ?? "") || 0;
    if (row.runtimeId) for (const entry of items[index] ?? []) {
      if (entry.visibility === "local" && entry.item.runId === row.runtimeId && entry.item.updatedAt)
        latest = Math.max(latest, DateTime.toEpochMillis(entry.item.updatedAt));
    }
    const mins = latest ? quietMinutes({...row,updatedAt:new Date(latest).toISOString()}, now) : null;
    return mins === null ? [] : [{row, label:row.name+" · No update for "+mins+" min"}];
  });
  const needsReview=cards.filter(card=>card.status==="Completed · Unverified"||card.status==="Check failed");
  const checked=cards.filter(card=>["Checks passed","Review passed","Reviewed"].includes(card.status)).length;
  const modelChanges=rows.filter((row,i)=>row.model && reports[i] && reports[i]!==row.model);
  const reviews = (continuing ? [] : manager?.goal?.portions ?? []).filter(part=>part.reviewRole).map(part=>
    part.agentName+" · "+(part.reviewRole==="review"?"Independent review":"Gated action")+" · "+(part.dispatchState?.replaceAll("_"," ") ?? "Waiting"));
  const evidenceSummary=checked+" assignments with passing checks · "+needsReview.length+" to review";
  useVoiceActions([
    ...(macDesktop?[{
      phrases:["read quiet assignments","who has gone quiet"],
      run:()=>quiet.length ? quiet.map(q=>q.label).join(". ")+". Status unchanged." : "No working assignment has a known update older than fifteen minutes.",
    },...quiet.map(({row},i)=>({phrases:["inspect quiet assignment "+(i+1)],run:()=>{
      onSelect(row.id); return row.name+" selected. No work restarted.";
    }})),{
      phrases:["read review gates"],run:()=>reviews.join(". ")||"No independent review gates.",
    },{
      phrases:["read team verification","what needs verification"],
      run:()=>[evidenceSummary,...needsReview.map(c=>c.row.name+". "+c.status)].join(". "),
    },{
      phrases:["read model differences"],
      run:()=>modelChanges.length?modelChanges.map(row=>row.name+" selected "+row.model+", reported "+reports[rows.indexOf(row)]).join(". "):"No confirmed model differences. Some models may be unreported.",
    },...needsReview.map(({row},i)=>({phrases:["open review item "+(i+1)],run:()=>{onSelect(row.id);return row.name+" selected.";}}))]:[]),
    {phrases:["read team models"],run:()=>rows.map((row,i)=>row.name+" selected "+(row.model??"unknown")+", reported "+(reports[i]??"unknown")).join(". ")||"No assignments."},
    {
      phrases: ["read team board", "read agent board", "read delegation map", "who delegated what"],
      run: () =>
        [
          coordinator + " coordinates.",
          ...leadSkills,
          ...cards.map(({ index, row, status, detail, skills }) =>
            [from(index) + " delegated to " + row.name, row.title, status, detail, ...skills]
              .filter(Boolean)
              .join(". "),
          ),
        ].join(". "),
    },
    {
      phrases: ["read team skills", "what skills are the agents using"],
      run: () =>
        [
          ...leadSkills.map((skill) => coordinator + ". " + skill),
          ...cards.map(
            ({ row, skills }) => row.name + ". " + (skills.join(". ") || "No skill recorded."),
          ),
        ].join(". ") || "No assignments.",
    },
  ]);

  const byParent = useMemo(() => {
    const groups = new Map<number | null, typeof cards>();
    for (const card of cards) {
      const parent = parents[card.index] ?? null;
      const branch = groups.get(parent) ?? [];
      branch.push(card);
      groups.set(parent,branch);
    }
    if (macDesktop) for (const branch of groups.values())
      branch.sort((a,b) => Number(b.lane === "Working") - Number(a.lane === "Working"));
    return groups;
  }, [cards,parents]);

  function branches(parent: number | null, depth = 0): ReactNode {
    const children = byParent.get(parent);
    if (!children?.length) return null;
    return (
      <ul
        className="min-w-0"
        data-branches={children.length}
        data-root-branches={depth === 0 ? "" : undefined}
        aria-label={"Delegated by " + from(children[0]!.index)}
      >
        {children.map(({ row, status, lines, lane, index, detail }) => {
          const live = lane === "Working";
          const state = phase(row);
          const returned = state === "Done";
          const StatusIcon = statusIcons[state];
          const source = from(index);
          return (
            <li
              key={row.id}
              className="map-branch"
            >
              <button
                type="button"
                data-node={index}
                {...threadReference(row.remote??(row.threadId?{environmentId,threadId:row.threadId}:null))}
                data-parent={parent ?? "origin"}
                data-phase={state}
                data-highlight={highlight ? state === highlight : undefined}
                data-recent-return={returned && !manager?.earlier && row.updatedAt && Date.now() - Date.parse(row.updatedAt) < 6000 ? "" : undefined}
                data-handoff={returned ? "return" : live ? "send" : "idle"}
                aria-pressed={selected === row.id}
                onClick={() => onSelect(row.id)}
                title={row.name === row.title ? row.name : row.name + " · " + row.title}
                className="map-node"
              >
                <span className="map-heading">
                  <Bot size={21} strokeWidth={2.4} aria-hidden />
                  <span className="sr-only">{index + 1} · </span>
                  <strong>{row.name}</strong>
                </span>
                <span className="map-body">
                <span className="map-link">{returned ? "Returned to " : "From "}{source}</span>
                {row.remote && <span className="map-meta">{row.remote.label} · {row.remote.stoppedThere===false ? "Stop pending" : returned ? "Returned" : "Linked computer"}</span>}
                {row.title !== row.name && <span className="map-title">{row.title}</span>}
                <span className="map-status"><StatusIcon size={13} aria-hidden />{row.needsHelp ? phaseLabel(row) : status}</span>
                {!!row.prerequisites?.length && !status.startsWith("Waiting for") && (
                  <span className="map-meta">After {row.prerequisites.join(", ")}</span>
                )}
                {state === "Failed" && <span className="team-action line-clamp-3">{failureText(row)}</span>}
                {row.needsHelp ? <span className="team-action">{decisionText(row)}</span> :
                  detail && <span className="line-clamp-2">{detail}</span>}
                {lines.length ? (
                  lines.map(({kind, label, names}) => (
                    <span
                      key={kind}
                      className={
                        "grid min-w-0 gap-0.5 rounded-md px-1.5 py-1 " +
                        (kind === "invoked" || kind === "reported"
                          ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
                          : kind === "failed"
                            ? "bg-amber-500/10 text-amber-800 dark:text-amber-300"
                            : "bg-muted/50 text-muted-foreground")
                      }
                    >
                      <span className="flex items-center gap-1 font-medium">
                        <Sparkles aria-hidden className="size-3 shrink-0" />
                        {label}
                      </span>
                      <span>{names}</span>
                    </span>
                  ))
                ) : null}
                <span className="map-meta">
                  {row.model && reports[index] && row.model !== reports[index]
                    ? <span>Selected {row.model} · Reported {reports[index]}</span>
                    : <span>{reports[index] ?? row.model}</span>}
                  <Time row={row} environmentId={environmentId} />
                </span>
                </span>
              </button>
              {branches(index, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <div
      aria-label="Team board"
      role="region"
      className="team-map grid min-w-0 gap-3" data-working={working}
      onKeyDown={(event) => {
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
        const index = buttons.findIndex((button) => button === event.target);
        if (index < 0) return;
        event.preventDefault();
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? buttons.length - 1
              : index + (event.key === "ArrowDown" ? 1 : -1);
        buttons[next]?.focus();
      }}
    >
      <div className="min-w-0">
        <TeamIndicators board goal={manager?.goal} rows={rows} managerId={manager?.threadId} environmentId={environmentId}
          earlier={!!manager?.earlier} filter={highlight} setFilter={setFocused} />
        <HandoffCanvas>
          <div className="map-node map-origin" data-node="origin">
            <div className="map-heading">
              {coordinator === "Main chat" ? <UserRound size={23} aria-hidden /> : <Bot size={23} aria-hidden />}
              <strong>{coordinator === "Main chat" ? "You" : coordinator}</strong>
            </div>
            <div className="map-body">
              <span className="map-title" title={manager?.request}>{manager?.request || (coordinator === "Main chat" ? "Team request" : "Team coordinator")}</span>
              {leadSkills.map(skill => <span className="map-meta" key={skill}>{skill}</span>)}
            </div>
          </div>
          {branches(null)}
        </HandoffCanvas>
        {macDesktop && cards.length>0 && <div className="mt-2 grid gap-1 text-xs">
          {quiet.map(({row,label},i)=><button type="button" key={row.id}
            title={"Inspect quiet assignment "+(i+1)}
            className="rounded-md border border-(--orbit-warn)/30 px-2 py-1 text-left text-(--orbit-warn)"
            onClick={()=>onSelect(row.id)}>{i+1}. {label} · Inspect</button>)}
          {reviews.map((line,i)=><span className="block text-xs" key={i}>{line}</span>)}
          {(checked > 0 || modelChanges.length > 0) && <span className="text-muted-foreground">{evidenceSummary}{modelChanges.length>0?" · "+modelChanges.length+" model differences":""}</span>}
          {needsReview.length > 0 && <details><summary className="cursor-pointer">Review evidence · {needsReview.length}</summary>
          {needsReview.map(({row,status},i)=><button type="button" key={row.id} aria-label={"Open review item "+(i+1)} className="truncate rounded-md px-2 py-1 text-left hover:bg-muted"
            onClick={()=>onSelect(row.id)}>{i+1}. {row.name} · {status==="Check failed"?"Review failed check":"Review evidence"}</button>)}</details>}
        </div>}
      </div>
    </div>
  );
}
function makeBoardAtom(key:string,environmentId:EnvironmentId){
    const ids = JSON.parse(key) as (ThreadId | null)[];
    return Atom.make((get) => ({
      items:ids.map(id=>id?get(environmentThreadDetails.visibleTurnItemsAtom(scopeThreadRef(environmentId,id))):[]),
      reports:ids.map(id=>{
        const projection=id?get(environmentThreadDetails.quietThreadAtom(scopeThreadRef(environmentId,id)))?.projection:null;
        return projection?lastReport(projection.providerTurns,projection.thread.activeProviderThreadId):null;
      })
    }));
}

const boardAtom=Atom.family((environmentId:EnvironmentId)=>Atom.family((key:string)=>makeBoardAtom(key,environmentId)));
