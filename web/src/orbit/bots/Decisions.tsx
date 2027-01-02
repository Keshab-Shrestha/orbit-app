import type { EnvironmentId } from "@orbit/contracts";
import { useRef, useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { goalErrorText, isBotPlan } from "../helpers/goalModel";
import { useGoals } from "../helpers/useGoals";
import { showToast } from "../knowledge/Toast";
import { BotFace } from "./BotFace";
import { useListMotion } from "../../motion/listMotion";
import { leave } from "./botMotion";
import { showBotView } from "./botView";
import { JobRating } from "./JobRating";
import { changeGuide, dropLine, waitingLines } from "./guideModel";
import { counted, jobState, nameList, refreshBots, stoppedPart, useBotOfChat, useOpenThread, type Bot, type BotJob, type GuideLine } from "./useBots";
import "./bots.css";
import "./crew.css";

/** More cards would hide the message box. */
const SHOWN = 3;
const KIND_LINES = { principle: "New principle for the guide", goal: "New goal for the guide", research: "New way to test ideas, for the guide" } as const;

function Card({ bot, title, detail, children }: { readonly bot: Bot; readonly title: string; readonly detail: string; readonly children: ReactNode }) {
  return <li><BotFace bot={bot} size={36} mood="awake" /><span><b>{title}</b><small>{detail}</small></span><div>{children}</div></li>;
}
/** The card of a button. A card goes away when its decision starts, and comes back when Orbit refuses the decision. */
const cardOf = (button: HTMLElement) => button.closest("li");

/** A line that a bot wants to remember for all later work. */
export function GuideCard({ bot, line }: { readonly bot: Bot; readonly line: GuideLine }) {
  const [busy, setBusy] = useState(false);
  const decide = async (button: HTMLElement, change: () => Promise<boolean>) => {
    setBusy(true);
    const comeBack = await leave(cardOf(button));
    if (!(await change())) comeBack();
    setBusy(false);
  };
  return (
    <Card bot={bot} title={line.text} detail={KIND_LINES[line.kind]}>
      <Button size="orbit" variant="outline" disabled={busy} onClick={(event) => void decide(event.currentTarget, () => dropLine(bot, line))}>Skip</Button>
      <Button size="orbit" disabled={busy} onClick={(event) => void decide(event.currentTarget, () => changeGuide(bot, { op: "keep", line: line.id }))}>Keep</Button>
    </Card>
  );
}

export function PlanCard({ bot, job, environmentId }: { readonly bot: Bot; readonly job: BotJob; readonly environmentId: EnvironmentId }) {
  const open = useOpenThread(environmentId);
  const { goals, refresh } = useGoals(environmentId);
  const approve = useAtomCommand(serverEnvironment.approveGoal, { label: "plan approve", reportFailure: false });
  const [busy, setBusy] = useState(false);
  // A plan with its own review on the Board has no quick approval here.
  const goal = goals.find((row) => row.goalTaskId === job.id && isBotPlan(row));
  const onApprove = async (button: HTMLElement) => {
    if (!goal) return;
    setBusy(true);
    const comeBack = await leave(cardOf(button));
    const result = await approve({ environmentId, input: { goalTaskId: goal.goalTaskId } });
    setBusy(false);
    if (result._tag === "Failure") {
      comeBack();
      showToast({ text: goalErrorText(result.cause), tone: "error" });
    }
    refresh();
    refreshBots();
  };
  return (
    <Card bot={bot} title={job.title} detail={`Plan with ${job.parts.length === 1 ? "1 part" : `${job.parts.length} parts`}, for ${nameList(job.parts)}${job.risks?.length ? `. ${job.risks.join(". ")}` : ""}`}>
      <Button size="orbit" variant="outline" onClick={() => open(job.thread)}>Look</Button>
      {goal && <Button size="orbit" disabled={busy} onClick={(event) => void onApprove(event.currentTarget)}>Approve</Button>}
    </Card>
  );
}

function StoppedCard({ bot, job, environmentId }: { readonly bot: Bot; readonly job: BotJob; readonly environmentId: EnvironmentId }) {
  const open = useOpenThread(environmentId);
  const part = stoppedPart(job)!;
  return (
    <Card bot={bot} title={job.title} detail={`${part.name} stopped at “${part.title}”`}>
      <Button size="orbit" variant="outline" onClick={() => open(part.thread ?? job.thread)}>Look</Button>
      <Button size="orbit" onClick={() => open(part.thread ?? job.thread, "Try this part again.")}>Try again</Button>
    </Card>
  );
}

/** Everything that waits for the owner, in one list: plans, stopped work and lines for the guide. */
export function Decisions({ bot, thread, environmentId }: { readonly bot: Bot; readonly thread: string; readonly environmentId: EnvironmentId }) {
  const jobs = (state: "waiting" | "failed") => bot.jobs.filter((job) => jobState(job) === state);
  const cards = [
    ...jobs("waiting").map((job) => ({ view: "jobs" as const, card: <PlanCard key={job.id} bot={bot} job={job} environmentId={environmentId} /> })),
    ...jobs("failed").map((job) => ({ view: "jobs" as const, card: <StoppedCard key={job.id} bot={bot} job={job} environmentId={environmentId} /> })),
    ...waitingLines(bot).map((line) => ({ view: "notes" as const, card: <GuideCard key={line.id} bot={bot} line={line} /> })),
  ];
  if (cards.length === 0) return null;
  const hidden = cards.slice(SHOWN);
  return (
    <section className="bot-asks" aria-label="Decisions">
      <h3>I need you for {counted(cards.length, "decision").toLowerCase()}:</h3>
      <ul>{cards.slice(0, SHOWN).map(({ card }) => card)}</ul>
      {hidden.length > 0 && <button type="button" className="bot-more" onClick={() => showBotView(thread, hidden[0]!.view)}>{hidden.length} more</button>}
    </section>
  );
}

/** The newest small job of a chat, until the owner rates it or hides the question. */
const skipped = new Set<string>();
const unratedJob = (bot: Bot | null, thread: string) => {
  const job = bot?.small.find((row) => row.thread === thread && !row.open);
  return job && !job.rating && !skipped.has(job.id) ? job : undefined;
};
export const useHasSmallJob = (thread: string): boolean => unratedJob(useBotOfChat(thread), thread) !== undefined;

/** Asks about a small job in its chat, because Orbit counts only what the owner rates. */
export function SmallJobAsk({ thread, environmentId }: { readonly thread: string; readonly environmentId: EnvironmentId }) {
  const bot = useBotOfChat(thread);
  const [, setSkips] = useState(0);
  const job = unratedJob(bot, thread);
  if (!bot || !job) return null;
  return (
    <section className="small-job chat-content-lane" aria-label="Rate the small job">
      <p>Is “{job.title}” done well?</p>
      <JobRating bot={bot} job={job} environmentId={environmentId} />
      <Button size="orbit" variant="ghost" onClick={() => { skipped.add(job.id); setSkips((count) => count + 1); }}>Not now</Button>
    </section>
  );
}

const linesOfChat = (bot: Bot | null, thread: string) => (bot ? waitingLines(bot).filter((line) => line.thread === thread).slice(0, SHOWN) : []);
/** This chat has lines for the guide that the owner has not decided. */
export const useHasGuideAsk = (thread: string): boolean => linesOfChat(useBotOfChat(thread), thread).length > 0;

/** The lines that the bot proposed in this chat, at the end of the chat. */
export function GuideAsk({ thread }: { readonly thread: string }) {
  const bot = useBotOfChat(thread);
  const lines = linesOfChat(bot, thread);
  const root = useRef<HTMLElement>(null);
  useListMotion(root);
  if (!bot || lines.length === 0) return null;
  return (
    <section ref={root} className="bot-asks chat-content-lane" aria-label="Lines for the guide">
      <h3>Should I remember this for all later work?</h3>
      <ul>{lines.map((line) => <GuideCard key={line.id} bot={bot} line={line} />)}</ul>
    </section>
  );
}
