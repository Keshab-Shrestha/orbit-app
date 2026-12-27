import { squashAtomCommandFailure } from "@orbit/client-runtime/state/runtime";
import { TrimmedNonEmptyString, type EnvironmentId, type Goal } from "@orbit/contracts";
import { useRef, useState } from "react";

import { useOrbitQuery, type OrbitApi } from "../../orbit/api";
import { useGoals } from "../../orbit/helpers/useGoals";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";

const loadRoster = (api: OrbitApi) => api.agents.list();
type Props = { environmentId: EnvironmentId; goal: Goal; index: number };
type Candidate = { id: string; name: string };

function ReassignmentForm({ environmentId, goal, index, candidates }: Props & { candidates: readonly Candidate[] | null }) {
  const approve = useAtomCommand(serverEnvironment.approveGoal, { reportFailure: false });
  const { refresh } = useGoals(environmentId);
  const inspect = useAtomCommand(serverEnvironment.inspectAssignment, { reportFailure: false });
  const [inspection, setInspection] = useState("");
  const [checking, setChecking] = useState(false);
  const [choice, setChoice] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const submitted = useRef(false);
  const part = goal.portions[index]!;
  const available = candidates?.filter(candidate => candidate.id !== part.agentId);
  const canSubmit = goal.status==="approved" && part.dispatchState==="needs_attention" && !sending && choice.trim() !== "" && choice !== part.agentId &&
    (!available || available.some(candidate => candidate.id === choice));

  async function checkWork() {
    if (!part.assignmentId || sending || checking) return;
    setChecking(true);
    try {
      const result = await inspect({environmentId,input:{inspectAssignment:{
        goalTaskId:goal.goalTaskId,assignmentId:part.assignmentId,revision:goal.updatedAt,
      }}});
      setInspection(result._tag==="Success" && result.value.inspection ||
        "Could not inspect this run. Open its original chat to review the evidence.");
    } catch {
      setInspection("Could not reach the project. Check the connection and try again.");
    }
    setChecking(false);
  }

  async function submit(acceptWorkspace=false) {
    if (submitted.current || (acceptWorkspace ? !part.execution?.pendingFiles : !canSubmit)) return;
    submitted.current = true;
    setSending(true);
    setError("");
    await (async () => {
      const result = await approve({ environmentId, input: {
        goalTaskId: goal.goalTaskId,
        portion: { index, revision: goal.updatedAt, ...(acceptWorkspace ? {acceptWorkspace:true} : {replacementAgentId: TrimmedNonEmptyString.make(choice.trim())}) },
      } });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    })().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : "Could not reassign this task.");
    }).finally(() => {
      refresh();
      submitted.current = false;
      setSending(false);
    });
  }

  if (part.dispatchState==="completed") return <div className="space-y-1 text-xs">
    <button type="button" className="underline" disabled={checking} onClick={()=>void checkWork()}>
      {checking?"Checking saved work…":"Review saved result"}
    </button>
    {inspection && <p role="status" className="whitespace-pre-wrap break-words text-muted-foreground">{inspection}</p>}
  </div>;
  if (part.execution?.pendingFiles && part.dispatchState==="needs_attention") return <div className="space-y-2 text-xs">
    <p>Review the files in your workspace. Starting will use the current versions and allow the assigned agent to edit them.</p>
    {part.outputs?.map((path,i)=>{
      const before=part.execution?.baseline?.[i], now=part.execution?.pendingFiles?.[i];
      return before===now ? null : <p key={path} className="break-words">{path} · {now==="absent"?"Removed":before==="absent"?"Added":"Changed"}</p>;
    })}
    <Button type="button" size="sm" disabled={sending} onClick={()=>void submit(true)}>Use reviewed files and start</Button>
    {error && <p role="alert">{error}</p>}
  </div>;
  return <form onSubmit={event => { event.preventDefault(); void submit(); }} className="space-y-2 py-1">
    {part.assignmentId && (part.startedTaskId || part.execution?.assessment) && part.dispatchState==="needs_attention" &&
      <div className="space-y-1">
        <button type="button" disabled={checking || sending} className="text-xs underline" onClick={()=>void checkWork()}>
          {checking ? "Checking saved work…" : "Inspect saved work"}
        </button>
        {inspection && <p role="status" className="whitespace-pre-wrap break-words text-xs text-muted-foreground">{inspection}</p>}
      </div>}
    <label className="grid gap-1 text-xs font-medium">
      Replacement teammate
      {available ? <select value={choice} disabled={sending} onChange={event => setChoice(event.target.value)}
        className="w-full rounded-md border border-border bg-background p-2">
        <option value="">{available.length ? "Choose a teammate" : "No other teammate available"}</option>
        {available.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
      </select> : <input value={choice} onChange={event => setChoice(event.target.value)} disabled={sending}
        placeholder="Agent ID on this server" className="rounded-md border border-border bg-background p-2" />}
    </label>
    <Button type="submit" size="sm" disabled={!canSubmit}>{sending ? "Reassigning…" : "Confirm reassignment"}</Button>
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
  </form>;
}

function RosterReassignment(props: Props) {
  const roster = useOrbitQuery(["agents"], loadRoster);
  if (roster.error) return <button type="button" className="text-xs underline" onClick={roster.reload}>Retry loading teammates</button>;
  if (!roster.data) return <p role="status" className="text-xs">Loading teammates…</p>;
  return <ReassignmentForm {...props} candidates={roster.data.filter(agent => agent.status !== "paused")} />;
}

export function ReassignPortion(props: Props) {
  const primary = usePrimaryEnvironmentId();
  // The REST roster belongs to the primary machine. Remote IDs are validated
  // by the selected environment before the scheduler can take the assignment.
  if (props.goal.portions[props.index]?.dispatchState==="completed" || props.goal.portions[props.index]?.execution?.pendingFiles) return <ReassignmentForm {...props} candidates={null}/>;
  return primary === props.environmentId ? <RosterReassignment {...props} /> : <ReassignmentForm {...props} candidates={null} />;
}
