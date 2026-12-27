import {Discovery} from "../automations/WorkflowDiscovery";
import {WorkIntelligence} from "./WorkIntelligence";
import {LearningInsights,useEvidence} from "./ContinuousLearning";
import type {LearningReview} from "@orbit/shared/agentPerformance";
import {RecurringIssues,Outcomes} from "./ImprovementEvidence";
import {Link} from "@tanstack/react-router";
import type {Agent, Task} from "../api";
import { LearningHistory } from "./LearningHistory";
import {macDesktop} from "../../lib/macDefaults";
import {useVoiceActions} from "../../orbit/voice/voiceActions";
import {MacReviewAction} from "../../components/chat/MacReviewAction";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import type { Improvement, OrbitApi } from "../api";
import { SuggestionOrigin } from "../knowledge/SuggestionOrigin";
import { ConfirmButton } from "../knowledge/controls";
import { Card, Chip, ErrorLine, Section } from "../ui";
import { lineDiff } from "./lineDiff";
import { Modal } from "./Modal";

// An Improver agent edits souls and own skills. Waiting edits need the owner. Applied edits can be reverted.

const APPLIED_SHOWN = 20;
const SECTION_TITLE = "text-[length:var(--orbit-text-caption)] font-semibold text-[var(--orbit-fg-2)]";
const CAPTION = "text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)] [overflow-wrap:anywhere]";
const ROW_TONE = { add: "bg-[var(--orbit-success-soft)] text-[var(--orbit-fg)]", del: "bg-[var(--orbit-danger-soft)] text-[var(--orbit-fg)]", same: "text-[var(--orbit-fg-3)]" } as const;
const SIGN = { add: "+ ", del: "- ", same: "  " } as const;

const kindLabel = (item: Improvement) => (item.kind === "soul" ? "Soul" : "Skill");
const nameOf = (item: Improvement) => item.targetName ?? item.target;
const when = (ms: number) => new Date(ms).toLocaleString();
const stateLabel = (state: Improvement["state"]) => state.charAt(0).toUpperCase() + state.slice(1);

export function DiffView({ oldText, newText }: { readonly oldText: string; readonly newText: string }) {
  const rows = lineDiff(oldText, newText);
  return (
    <pre aria-label="Changes" className="max-h-96 overflow-auto rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] p-2 font-mono text-[length:var(--orbit-text-caption)]">
      {rows.map((row, index) =>
        row.kind === "skip" ? (
          <div key={index} className="text-[var(--orbit-fg-3)]">{`… ${row.count} unchanged lines`}</div>
        ) : (
          <div key={index} data-diff={row.kind} className={`whitespace-pre-wrap [overflow-wrap:anywhere] ${ROW_TONE[row.kind]}`}>{`${SIGN[row.kind]}${row.text}`}</div>
        ),
      )}
    </pre>
  );
}

interface Actions {
  readonly busy: boolean;
  readonly decide:(item:Improvement,verb:"Approve"|"Reject"|"Revert")=>Promise<string>;
  readonly onApprove: (item: Improvement) => void;
  readonly onReject: (item: Improvement) => void;
  readonly onRevert: (item: Improvement) => void;
}

function Buttons({ item, actions }: { readonly item: Improvement; readonly actions: Actions }) {
  if (item.state === "proposed") {
    return (
      <>
        <Button size="orbit" variant="default" disabled={actions.busy} onClick={() => actions.onApprove(item)}>Approve</Button>
        <Button size="orbit" variant="outline" disabled={actions.busy} onClick={() => actions.onReject(item)}>Reject</Button>
      </>
    );
  }
  if (item.state === "applied") {
    return <ConfirmButton label="Revert" confirmLabel="Revert it" disabled={actions.busy} onConfirm={() => actions.onRevert(item)} />;
  }
  return null;
}

function Row({ item, actions, onOpen }: { readonly item: Improvement; readonly actions: Actions; readonly onOpen: () => void }) {
  return (
    <li>
      <Card className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 text-left">
          <span className="flex flex-wrap items-center gap-2">
            <span className="break-words text-[length:var(--orbit-text-body)] font-semibold">{nameOf(item)}</span>
            <Chip>{kindLabel(item)}</Chip>
            <span className={CAPTION}>{when(item.createdAt)}</span>
          </span>
          <span className={CAPTION}>{item.why}</span>
          {macDesktop && <span className={CAPTION}>{item.evidence.length ? item.evidence.length+" evidence "+(item.evidence.length===1?"item":"items") : "No evidence supplied"} · Shared across projects</span>}
        </button>
        {item.sourceRef && <SuggestionOrigin source={item.sourceRef} />}
        {item.state === "proposed" ? (
          <Button size="orbit" variant="outline" disabled={actions.busy} onClick={onOpen}>Review</Button>
        ) : <span className="flex gap-1.5"><Buttons item={item} actions={actions} /></span>}
      </Card>
    </li>
  );
}

function ImprovementPanel({ item, tasks, actions, error, onClose,review }: { review?:LearningReview|undefined; readonly tasks: readonly Task[]; readonly item: Improvement; readonly actions: Actions; readonly error: string | null; readonly onClose: () => void }) {
  const evidence = item.evidence.map(line=>{
    const task=macDesktop ? tasks.find(t=>t.id===line.trim()) : undefined;
    return {task,line:task?[task.title,task.state,task.rating ? task.rating+" out of 5" : "Unrated",task.ratingNote].filter(Boolean).join(" · "):line};
  });
  useVoiceActions(macDesktop?[{phrases:["read improvement evidence"],run:()=>evidence.slice(0,5).map(e=>e.line.slice(0,280)).join(". ")||"No evidence was supplied."},{phrases:["read the difference"],run:()=>[nameOf(item),item.why,
    ...lineDiff(item.oldText,item.newText).filter(r=>r.kind!=="same"&&r.kind!=="skip").slice(0,8).map(r=>(r.kind==="del"?"Removed ":"Added ")+('text' in r?r.text:'').slice(0,160))].join(". ")},
    {phrases:["apply to this project"],run:()=>"This changes the agent across projects. Review the shared change before approving."}]:[]);
  return (
    <Modal title={`${nameOf(item)} (${kindLabel(item).toLowerCase()})`} variant="drawer" wide onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Chip>{stateLabel(item.state)}</Chip>
          <Chip>{kindLabel(item)}</Chip>
        </div>
        {error ? <ErrorLine>{error}</ErrorLine> : null}
        <section className="flex flex-col gap-1">
          <h3 className={SECTION_TITLE}>Source</h3>
          <SuggestionOrigin source={item.sourceRef} />
        </section>
        {macDesktop&&<Outcomes key={item.id} item={item} tasks={tasks} review={review}/>}
        <DiffView oldText={item.oldText} newText={item.newText} />
        <section className="flex flex-col gap-1">
          <h3 className={SECTION_TITLE}>Why</h3>
          <p className="whitespace-pre-wrap text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)] [overflow-wrap:anywhere]">{item.why}</p>
        </section>
        <section className="flex flex-col gap-1">
          <h3 data-review-commands="change" className={SECTION_TITLE}>Evidence</h3>
          {item.evidence.length === 0 ? <p className={CAPTION}>No evidence given</p> : (
            <ul className="flex flex-col gap-0.5">{evidence.map(({task,line}, index) => <li key={index} className={CAPTION}>
              {task ? <Link className="underline underline-offset-2" to="/orbit/work" search={{tab:"board"}} hash={task.id}>{line}</Link> : line}
            </li>)}</ul>
          )}
        </section>
        {item.sourceAgent && (
          <section className="flex flex-col gap-1">
            <h3 className={SECTION_TITLE}>Proposed by</h3>
            <p className={CAPTION}>{item.sourceAgent}</p>
          </section>
        )}
        <section className="flex flex-col gap-1">
          <h3 className={SECTION_TITLE}>When</h3>
          <p className={CAPTION}>{when(item.createdAt)}{item.decidedAt === null ? "" : `. Decided ${when(item.decidedAt)}`}</p>
        </section>
        <div className="flex gap-1.5">
          {macDesktop?actions.busy?<span role="status">Waiting for owner…</span>:
            (["Approve","Reject","Revert"] as const).map(verb=>(verb==="Revert"?item.state==="applied":item.state==="proposed")&&
             <MacReviewAction key={verb} label={verb+" suggestion"} target={nameOf(item)+" · shared "+kindLabel(item)}
             aliases={[verb.toLowerCase()+" this suggestion"]} revision={JSON.stringify(item)} submit={()=>actions.decide(item,verb)}/>)
            :<Buttons item={item} actions={actions} />}
          <Button size="orbit" variant="outline" onClick={onClose}>Close</Button>
        </div>
      </div>
    </Modal>
  );
}

export function ImprovementsView({ items, api, onChanged, tasks=[], learningAgents }: {
  readonly tasks?: readonly Task[];
  readonly learningAgents?: readonly Agent[];
  readonly items: ReadonlyArray<Improvement>;
  readonly api: OrbitApi;
  readonly onChanged?: () => void;
}) {
  const evidence=useEvidence(macDesktop);
  const [busy, setBusy] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const waiting = items.filter((item) => item.state === "proposed");
  const applied = items.filter((item) => item.state === "applied");
  const run = async (call: () => Promise<Improvement>) => {
    setBusy(true);
    setError(null);
    await (async () => {
      await call();
      onChanged?.();
    })().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => {
      setBusy(false);
    });
  };
  const actions: Actions = {
    decide:async(item,verb)=>{
      if(busy||openId!==item.id)return "Review again";
      let result="Change unconfirmed. Review the error.";
      await run(async()=>{
        const changed=await (verb==="Approve"?api.improvements.approve(item.id):verb==="Reject"?api.improvements.reject(item.id):api.improvements.revert(item.id));
        result=nameOf(changed)+". "+stateLabel(changed.state);
        setOpenId(null);
        return changed;
      });
      return result;
    },
    busy,
    onApprove: (item) => void run(() => api.improvements.approve(item.id)),
    onReject: (item) => void run(() => api.improvements.reject(item.id)),
    onRevert: (item) => void run(() => api.improvements.revert(item.id)),
  };
  const open = (item: Improvement) => {
    setError(null);
    setOpenId(item.id);
  };
  const picked = openId === null ? undefined : items.find((item) => item.id === openId);
  useVoiceActions(macDesktop&&!picked?[
    {phrases:["undo the last change"],run:()=>{
      const latest=applied.toSorted((a,b)=>(b.decidedAt??0)-(a.decidedAt??0))[0];
      if(!latest?.decidedAt||applied.filter(i=>i.decidedAt===latest.decidedAt).length!==1)return "Select an applied improvement to review.";
      open(latest);return nameOf(latest)+". Review this shared change. Say revert suggestion to preview undo.";
    }},
    ...waiting.map((item,i)=>({phrases:["review suggestion "+(i+1)],run:()=>{open(item);return nameOf(item)+". "+item.why}}))
  ]:[]);
  if (!learningAgents && waiting.length === 0 && applied.length === 0) return null;
  const shown = applied.slice(0, APPLIED_SHOWN);
  return (
    <>
      {macDesktop&&learningAgents&&<Discovery agents={learningAgents}/>}
      {macDesktop&&learningAgents&&<WorkIntelligence view="learning" agents={learningAgents} tasks={tasks}/>}
      {macDesktop&&learningAgents&&<LearningInsights api={api} agents={learningAgents} tasks={tasks} items={items} onReview={open} evidence={evidence} onChange={()=>onChanged?.()}/>}
      {macDesktop&&<RecurringIssues api={api} tasks={tasks.filter(task=>!evidence.data?.rows.some(r=>r.task===task.id))} items={items} refresh={()=>onChanged?.()}/>}
      {waiting.length > 0 ? (
        <Section title={`Improvements waiting for you (${waiting.length})`}>
          <ul className="flex flex-col gap-2">{waiting.map((item) => <Row key={item.id} item={item} actions={actions} onOpen={() => open(item)} />)}</ul>
        </Section>
      ) : null}
      {learningAgents ? (
        <LearningHistory items={items} tasks={tasks} agents={learningAgents} onReview={open} />
      ) : applied.length > 0 ? (
        <Section title={`Improvements applied (${applied.length})`}>
          <ul className="flex flex-col gap-2">{shown.map((item) => <Row key={item.id} item={item} actions={actions} onOpen={() => open(item)} />)}</ul>
        </Section>
      ) : null}
      {error && !picked ? <ErrorLine>{error}</ErrorLine> : null}
      {picked ? <ImprovementPanel review={evidence.data} tasks={tasks} item={picked} actions={actions} error={error} onClose={() => setOpenId(null)} /> : null}
    </>
  );
}
