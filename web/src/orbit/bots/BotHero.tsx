import type { EnvironmentId } from "@orbit/contracts";
import { useRef } from "react";

import { useListMotion } from "../../motion/listMotion";
import { BotFace } from "./BotFace";
import { BotMap } from "./BotMap";
import { showBotView } from "./botView";
import { Decisions } from "./Decisions";
import { JobBar } from "./JobBar";
import { ProofPictures } from "./Proof";
import { proofWord } from "./proofModel";
import { botSentence, jobState, jobTone, jobWord, partProof, useOpenThread, type Bot, type BotJob } from "./useBots";
import "./bots.css";

/** More rows would hide the message box. The Jobs view has all of them. */
const ROWS = 3;
const jobDetail = (job: BotJob): string => {
  if (jobState(job) === "working") return `${job.parts.filter((part) => part.state === "completed").length} of ${job.parts.length} parts done`;
  return job.status === "stopped" ? "You stopped this job" : [...new Set(job.parts.map((part) => proofWord(partProof(part))))].join(", ");
};

/** The start of the window of a bot. It shows what needs the owner, and the message box starts a new chat. */
export function BotHero({ bot, thread, environmentId }: { readonly bot: Bot; readonly thread: string; readonly environmentId: EnvironmentId }) {
  const open = useOpenThread(environmentId);
  const root = useRef<HTMLDivElement>(null);
  useListMotion(root);
  // The decisions have their own cards. Work in progress comes before finished work.
  const jobs = bot.jobs.filter((job) => jobState(job) === "working" || jobState(job) === "idle").toSorted((a, b) => Number(jobState(b) === "working") - Number(jobState(a) === "working"));
  const pictures = (job: BotJob) => {
    const part = job.parts.find((row) => row.proved?.pictures?.length);
    return part && <ProofPictures environmentId={environmentId} title={part.title} pictures={part.proved!.pictures!.slice(0, 2)} />;
  };
  return (
    <div ref={root} data-draft-hero="" className="bot-talk">
      <header>
        <BotFace bot={bot} size={56} mood="awake" />
        <h1>{bot.name}</h1>
        {botSentence(bot) && <p>{botSentence(bot)}</p>}
      </header>
      <BotMap bot={bot} onOpen={open} onAll={() => showBotView(thread, "jobs")} />
      <Decisions bot={bot} thread={thread} environmentId={environmentId} />
      {jobs.length > 0 && (
        <ul className="bot-needs">
          {jobs.slice(0, ROWS).map((job) => (
            <li key={job.id}>
              <em data-state={jobTone(job)}>{jobWord(job)}</em>
              <button type="button" onClick={() => showBotView(thread, "jobs", job.id)}><b>{job.title}</b><JobBar parts={job.parts} /><small>{jobDetail(job)}</small></button>
              {pictures(job)}
            </li>
          ))}
        </ul>
      )}
      {jobs.length > ROWS && <button type="button" className="bot-more" onClick={() => showBotView(thread, "jobs")}>All {bot.jobs.length} jobs</button>}
    </div>
  );
}
