import type { CSSProperties } from "react";

import { nameHue } from "../../sky/hues";
import { BotFace, Face } from "./BotFace";
import { partState, partWord, type Bot, type BotPart } from "./useBots";
import { useWorkerKinds } from "./workerKinds";

/** More workers would hide the message box. The Jobs view has all of them. */
const WORKERS = 5;
const ROW = 46;
const LINK = 64;
const ORDER = { failed: 0, working: 1, waiting: 2, idle: 3 } as const;
const rank = (part: BotPart) => ORDER[partState(part) ?? "waiting"];

/** The lines from the bot to its workers. While a worker works, a light goes to it along its line. */
function Links({ rows }: { readonly rows: ReadonlyArray<BotPart> }) {
  const height = rows.length * ROW;
  const middle = height / 2;
  const end = (index: number) => index * ROW + ROW / 2;
  return (
    <div className="bot-links" style={{ width: LINK, height }} aria-hidden>
      <svg width={LINK} height={height}>{rows.map((part, index) => (
        <path key={part.agent} pathLength={1} data-state={partState(part)} d={`M0 ${middle}C${LINK / 2} ${middle} ${LINK / 2} ${end(index)} ${LINK} ${end(index)}`} />
      ))}</svg>
      {rows.map((part, index) => partState(part) === "working" && (
        <span key={part.agent} style={{ top: middle, "--far": `${LINK}px`, "--down": `${end(index) - middle}px`, "--wait": `${index * -430}ms` } as CSSProperties}><i /></span>
      ))}
    </div>
  );
}

/** Who works for whom right now: you, the bot, and the workers of its open jobs. A worker shows its most important part. */
export function BotMap({ bot, onOpen, onAll }: { readonly bot: Bot; readonly onOpen: (thread: string) => void; readonly onAll: () => void }) {
  const kindOf = useWorkerKinds();
  const parts = bot.jobs.filter((job) => job.open && job.status === "approved").flatMap((job) => job.parts).toSorted((a, b) => rank(a) - rank(b));
  const workers = parts.filter((part, index) => parts.findIndex((row) => row.agent === part.agent) === index);
  if (workers.length === 0) return null;
  const rows = workers.slice(0, WORKERS);
  return (
    <div className="bot-map" role="group" aria-label="Who works on this">
      <div className="bot-node" data-you=""><em aria-hidden>You</em><small>You approve</small></div>
      <div className="bot-links" aria-hidden><svg width="36" height="4"><path pathLength={1} d="M0 2H36" /></svg></div>
      <div className="bot-node"><BotFace bot={bot} size={40} mood="awake" /><small>Splits the work</small></div>
      <Links rows={rows} />
      <ul>{rows.map((part) => {
        const state = partState(part);
        return (
          <li key={part.agent}><button type="button" disabled={!part.thread} title={part.thread ? `Open the work of ${part.name}` : undefined} onClick={() => onOpen(part.thread!)}>
            <Face kind={kindOf(part.agent)} size={28} hue={nameHue(part.name)} mood={state === "working" ? "working" : "still"} />
            <span><b>{part.name}</b><small>{part.title}</small></span>
            <small data-state={state}>{partWord(part)}</small>
          </button></li>
        );
      })}</ul>
      {workers.length > WORKERS && <button type="button" className="bot-more" onClick={onAll}>and {workers.length - WORKERS} more workers</button>}
    </div>
  );
}
