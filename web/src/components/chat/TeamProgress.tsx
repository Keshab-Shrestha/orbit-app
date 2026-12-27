import {AssignmentBars} from "../../orbit/overview/AssignmentBars";
import { incidentTitle } from "@orbit/shared/goalProgress";
import { TeamIndicators } from "./TeamIndicators";
import type { EnvironmentId, ThreadId } from "@orbit/contracts";
import { useState, type ComponentType } from "react";
import { ArrowUpRight, CheckCircle2, CircleAlert, PauseCircle, Timer, Activity, XCircle } from "lucide-react";
import type { TeamAssignment } from "../../orbit/helpers/teamActivity";
import { decisionGroups, decisionText, failureText, phase, phaseLabel, phases, type Phase } from "../../orbit/helpers/teamFlow";
import { useThreadVisibleTurnItems } from "../../state/entities";
import { runProgress } from "../../orbit/helpers/assignmentBoard";
import "./teamFlow.css";

const icons = { Done: CheckCircle2, Failed: XCircle, Stopped: PauseCircle, Review: CircleAlert, Working: Activity, Waiting: Timer };

export function RunPulse({ row, environmentId }: { row: TeamAssignment; environmentId: EnvironmentId }) {
  const items = useThreadVisibleTurnItems(row.threadId && !row.remote ? { environmentId, threadId: row.threadId } : null);
  const { step, report, finished, failed } = runProgress(row, items);
  const working = phase(row) === "Working";
  if (!working && !report && !finished && !failed) return null;
  return <span className="run-pulse">
    {working && <span role="progressbar" aria-label={row.name + " in progress"} className="run-wave" />}
    <span>{[working && (step || "Running"), finished > 0 && finished + " actions completed", failed > 0 && failed + " failed"].filter(Boolean).join(" · ")}</span>
    {(report || row.reported) && <span className="run-report"><b>Latest report</b> {report || row.reported}</span>}
  </span>;
}

export function TeamProgress({ goal, managerId, rows, environmentId, onSelect, Time, earlier, decisions }: {
  goal?: import("@orbit/contracts").Goal | null | undefined;
  rows: readonly TeamAssignment[];
  environmentId: EnvironmentId;
  onSelect: (id: string) => void;
  Time: ComponentType<{ row: TeamAssignment; environmentId: EnvironmentId }>;
  managerId?: ThreadId | undefined;
  earlier: boolean;
  decisions: boolean;
}) {
  const [filter, setFilter] = useState<Phase | null>(null);
  const scope = rows.some(row => phase(row) === filter) ? filter : null;
  const sorted = rows.filter(r => !scope || phase(r) === scope).toSorted((a,b) =>
    phases.indexOf(phase(a)) - phases.indexOf(phase(b)) || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  return <section className="team-progress" aria-label={decisions ? "Actions to review" : "Assignment progress"}>
    {!decisions && <TeamIndicators goal={goal} rows={rows} managerId={managerId} environmentId={environmentId}
      earlier={earlier} filter={scope} setFilter={setFilter} />}
    {!decisions&&sorted.length>1&&<details className="team-report"><summary>Assignment timeline</summary><AssignmentBars goal={earlier?null:goal} rows={sorted} select={onSelect}/></details>}
    {decisionGroups(sorted,decisions && !earlier ? goal : null).map(({detail,members}) => {
      const row=members[0]!;
      if (detail && members.length>1) return <details key={row.id} className="team-report">
        <summary>{incidentTitle(detail,members.length)}</summary>
        <p>{detail}</p>
        {members.map(item=><button type="button" className="team-event" data-phase="Review" key={item.id}
          onClick={()=>onSelect(item.id)}><strong>{item.name}</strong><span>{item.title}</span>
          <span className="event-time">Inspect assignment</span></button>)}
      </details>;
      const state = phase(row);
      const Icon = icons[state];
      return <button type="button" key={row.id} className="team-event" data-phase={state} onClick={() => onSelect(row.id)}>
        <span className="event-label"><Icon size={14} aria-hidden />{phaseLabel(row)}<ArrowUpRight size={14} aria-hidden /></span>
        <strong>{row.name}</strong>
        {row.title !== row.name && <span>{row.title}</span>}
        {state === "Failed" && <span className="team-action">{failureText(row)}</span>}
        {(state === "Working" || state === "Failed") && <RunPulse environmentId={environmentId} row={row} />}
        {state === "Review" && <span className="team-action">{decisionText(row)}</span>}
        {row.queueNote && <span>{row.queueNote}</span>}
        {row.remote && <span>{row.remote.label} · {row.remote.stoppedThere===false?"Stop pending on destination":"Linked assignment"}</span>}
        {row.origin && <span>{row.origin}</span>}
        {row.prerequisites?.length && !row.status.startsWith("Waiting for") ? <span>After {row.prerequisites.join(", ")}</span> : null}
        {row.history?.map((entry, index) => <span key={index}>Previously · {entry}</span>)}
        {state === "Done" && row.result && <span className="run-report">{row.result}</span>}
        <span className="event-time"><Time row={row} environmentId={environmentId} />
          {state === "Review" ? "Inspect assignment" : "Open details"}</span>
      </button>;
    })}
  </section>;
}
