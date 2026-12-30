import type { EnvironmentId } from "@orbit/contracts";
import { useLayoutEffect, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { useSkyAnchor } from "../../sky/skyPlace";
import { showBotView, useBotView } from "./botView";
import { ProofPictures } from "./Proof";
import { proofWord } from "./proofModel";
import { botSentence, counted, jobState, jobTone, jobWord, nameList, openParts, partProof, stoppedPart, useOpenThread, type Bot, type BotJob, type BotPart } from "./useBots";
import "./bots.css";

/** More rows would hide the message box. The Jobs view has all of them. */
const ROWS = 3;
const RANK = { waiting: 0, failed: 1, working: 2, idle: 3 } as const;
/** The places of busy workers round the station: the side, and the height from the middle in parts of the stage. */
const PLACES = [{ side: 1, height: 0.16 }, { side: -1, height: -0.2 }, { side: 1, height: -0.3 }, { side: -1, height: 0.28 }] as const;
const LABEL = 150;

/** The station in the place of the planet, with a small star for each worker that is busy or stopped. */
function Stage({ bot, onOpen }: { readonly bot: Bot; readonly onOpen: (thread: string) => void }) {
  const stage = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);
  // The panels reach a little farther than the radius.
  const radius = Math.min(size.height / 2.1, size.width / 4.4);
  useSkyAnchor(stage, radius);
  const { busy, stopped } = openParts(bot);
  const reach = size.width / 2 - LABEL;
  const stars = [...stopped, ...busy].slice(0, PLACES.length).map((part, index) => {
    const place = PLACES[index]!;
    const x = place.side * reach;
    const y = place.height * size.height;
    const start = (radius * 1.04) / Math.hypot(x, y);
    return { part, place, x: size.width / 2 + x, y: size.height / 2 + y, fromX: size.width / 2 + x * start, fromY: size.height / 2 + y * start };
  });
  return (
    <div ref={stage} className="bot-stage">
      {reach > radius * 1.3 && (
        <>
          <svg aria-hidden>{stars.map((star, index) => <line key={index} x1={star.fromX} y1={star.fromY} x2={star.x} y2={star.y} />)}</svg>
          {stars.map(({ part, place, x, y }, index) => (
            <button key={index} type="button" className="bot-star" disabled={!part.thread} data-side={place.side > 0 ? "right" : "left"} data-state={part.state === "needs_attention" && !part.retrying ? "failed" : "working"}
              style={{ left: x, top: y }} onClick={() => onOpen(part.thread!)} title={`Open the work of ${part.name}`}>
              <b>{part.name}</b><small>{part.title}</small>
            </button>
          ))}
        </>
      )}
    </div>
  );
}

const jobDetail = (job: BotJob): string => {
  const stopped = stoppedPart(job);
  switch (jobState(job)) {
    case "waiting": return `${counted(job.parts.length, "part")}, for ${nameList(job.parts)}`;
    case "failed": return `${stopped!.name} stopped at “${stopped!.title}”`;
    case "working": return `${job.parts.filter((part) => part.state === "completed").length} of ${job.parts.length} parts done`;
    default: return job.status === "stopped" ? "You stopped this job" : [...new Set(job.parts.map((part) => proofWord(partProof(part))))].join(", ");
  }
};

/** The start of the window of a bot. It shows what needs the owner, and the message box starts a new chat. */
export function BotHero({ bot, thread, environmentId }: { readonly bot: Bot; readonly thread: string; readonly environmentId: EnvironmentId }) {
  const { view } = useBotView(thread);
  const open = useOpenThread(environmentId);
  if (view !== "talk") return null;
  const jobs = bot.jobs.toSorted((a, b) => RANK[jobState(a)] - RANK[jobState(b)]);
  const action = (job: BotJob) => {
    const state = jobState(job);
    if (state === "waiting") return <Button size="orbit" onClick={() => open(job.thread)}>See plan</Button>;
    const stopped: BotPart | undefined = state === "failed" ? stoppedPart(job) : undefined;
    if (stopped) return <Button size="orbit" variant="outline" onClick={() => open(stopped.thread ?? job.thread, "Try this part again.")}>Try again</Button>;
    const part = job.parts.find((row) => row.proved?.pictures?.length);
    return part && <ProofPictures environmentId={environmentId} title={part.title} pictures={part.proved!.pictures!.slice(0, 2)} />;
  };
  return (
    <div data-draft-hero="" className="bot-talk">
      <Stage bot={bot} onOpen={open} />
      <h1>{bot.name}</h1>
      <p>{botSentence(bot)}</p>
      {jobs.length > 0 && (
        <ul className="bot-needs">
          {jobs.slice(0, ROWS).map((job) => (
            <li key={job.id}>
              <em data-state={jobTone(job)}>{jobWord(job)}</em>
              <button type="button" onClick={() => showBotView(thread, "jobs", job.id)}><b>{job.title}</b><small>{jobDetail(job)}</small></button>
              {action(job)}
            </li>
          ))}
        </ul>
      )}
      {jobs.length > ROWS && <button type="button" className="bot-more" onClick={() => showBotView(thread, "jobs")}>All {jobs.length} jobs</button>}
    </div>
  );
}
