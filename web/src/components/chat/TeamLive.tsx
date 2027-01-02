import { ArrowDown, ArrowUp, ChevronDown } from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { Face } from "../../orbit/bots/BotFace";
import type { RoomSteps } from "../../orbit/helpers/goalRoomModel";
import { EVERYONE, exchange, gist, ORBIT, YOU, type TalkLine } from "../../orbit/helpers/liveTalk";
import type { CraftKind } from "../../sky/craftKind";
import "./teamLive.css";

export type PersonState = "working" | "waiting" | "failed" | "next" | "done" | "idle";
export interface Person {
  /** The chat of this person, or the id of its work before the chat opens. */
  readonly id: string;
  readonly name: string;
  readonly kind: CraftKind | "bot";
  readonly hue: number;
  readonly state: PersonState;
  /** The state in the words of the board. */
  readonly word: string;
  /** What it does now. */
  readonly detail: string;
  /** The assignment to open. The lead has none. */
  readonly row: string | null;
  /** True for work of an earlier request. */
  readonly isEarlier: boolean;
}

const LINES = 60;
const NOBODY: ReadonlySet<string> = new Set();
const LONG = 320;
const NEAR_END = 48;
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function headline(lead: Person, team: ReadonlyArray<Person>): string {
  const everyone = [lead, ...team];
  const waiting = everyone.filter((person) => person.state === "waiting" || person.state === "failed");
  if (waiting.length) return waiting.length === 1 ? `${waiting[0]!.name} needs you` : `${waiting.length} need you`;
  const working = (team.some((person) => person.state === "working") ? team : everyone).filter((person) => person.state === "working");
  if (working.length) return working.length === 1 ? `${working[0]!.name} is working` : `${working.length} agents are working`;
  return team.some((person) => person.state === "next") ? "Work is queued" : "Nobody is working now";
}

function Bar({ person, done, total }: { readonly person: Person; readonly done: number | undefined; readonly total: number | undefined }) {
  // Without a count the bar only moves. It never shows a part that nobody measured.
  const isCounted = done !== undefined && total !== undefined;
  const part = person.state === "done" ? 1 : isCounted ? done / total : 0;
  if (!isCounted && person.state !== "working" && person.state !== "done" && person.state !== "next") return null;
  const isMoving = person.state === "working" && !isCounted;
  return (
    <span className="flow-bar" role="progressbar" aria-label={`Progress of ${person.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={isMoving ? undefined : Math.round(part * 100)} data-moving={isMoving || undefined}>
      <i style={isMoving ? undefined : { transform: `scaleX(${part})` }} />
    </span>
  );
}

/** One person of the flow: who, in what state, on what, and how far. */
function Card({ person, now, count, done, total, isPicked, onPick }: {
  readonly person: Person;
  readonly now: string | undefined;
  readonly count: string | undefined;
  readonly done: number | undefined;
  readonly total: number | undefined;
  readonly isPicked: boolean;
  readonly onPick: () => void;
}) {
  return (
    <button type="button" className="flow-card" aria-pressed={isPicked} onClick={onPick}>
      <Face kind={person.kind} hue={person.hue} size={34} mood={person.state === "working" ? "working" : "awake"} />
      <span>
        <span className="flow-name"><b>{person.name}</b><em>{person.word}</em></span>
        {(now || count) && <small><span>{now}</span>{count && <span>{count}</span>}</small>}
        <Bar person={person} done={done} total={total} />
      </span>
    </button>
  );
}

/** The messages on one arrow: the command down, and the answer up. */
function Arrow({ sent, back }: { readonly sent: string | undefined; readonly back: string | undefined }) {
  return (
    <div className="flow-arrow">
      {sent && <p key={`down:${sent}`}><ArrowDown aria-label="Sent" /><span><span>{sent}</span></span></p>}
      {back && <p key={`up:${back}`} data-back><ArrowUp aria-label="Came back" /><span><span>{back}</span></span></p>}
    </div>
  );
}

function Line({ line, people, renderText }: { readonly line: TalkLine; readonly people: ReadonlyMap<string, Person>; readonly renderText: (text: string) => ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const nameOf = (id: string) => (id === YOU ? "you" : id === EVERYONE ? "everyone" : people.get(id)?.name ?? "Another chat");
  const sender = people.get(line.from);
  const isLong = line.text.length > LONG || line.text.split("\n").length > 6;
  return (
    <li data-from={line.from === YOU ? "you" : undefined} style={{ "--hue": sender?.hue } as CSSProperties}>
      {sender ? <Face kind={sender.kind} hue={sender.hue} size={24} mood="still" /> : <span className="live-you" aria-hidden />}
      <div>
        <p><b>{line.from === YOU ? "You" : line.from === ORBIT ? "Orbit" : nameOf(line.from)}</b> {line.verb} <b>{nameOf(line.to)}</b><time dateTime={new Date(line.at).toISOString()}>{time(line.at)}</time></p>
        {line.text && <div className="live-text" data-clipped={(isLong && !isOpen) || undefined}>{renderText(line.text)}</div>}
        {isLong && <button type="button" className="flow-link" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>{isOpen ? "Show less" : "Show all"}</button>}
      </div>
    </li>
  );
}

/** The way of a command: you, the bot, the agents, and back. The messages are below it in full. */
export function TeamLive({ lead, team, lines, stepsOf, onOpen, renderText }: {
  readonly lead: Person;
  readonly team: ReadonlyArray<Person>;
  readonly lines: ReadonlyArray<TalkLine>;
  /** The step list of one person, when it keeps one. */
  readonly stepsOf: (id: string) => RoomSteps | undefined;
  /** Opens the chat of one assignment. */
  readonly onOpen: (row: string) => void;
  readonly renderText: (text: string) => ReactNode;
}) {
  const [pickedId, pick] = useState<string | null>(null);
  const [isPast, setIsPast] = useState(false);
  const [isListOpen, setIsListOpen] = useState<boolean | null>(null);
  const [limit, setLimit] = useState(LINES);
  const list = useRef<HTMLOListElement>(null);
  const isAtEnd = useRef(true);
  const people = new Map([lead, ...team].map((person) => [person.id, person]));
  const picked = pickedId === null ? undefined : people.get(pickedId);
  const found = picked ? lines.filter((line) => line.from === picked.id || line.to === picked.id) : lines;
  const shown = found.slice(-limit);
  const now = team.filter((person) => !person.isEarlier);
  const earlier = team.length - now.length;
  const steps = isPast ? team : now;
  // The arrows say the newest messages already, so the full list waits behind its bar.
  const hasList = isListOpen ?? (steps.length === 0 || picked !== undefined);
  const last = shown.at(-1)?.key;
  useLayoutEffect(() => {
    if (isAtEnd.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [last, pickedId, hasList]);
  const choose = (id: string) => {
    isAtEnd.current = true;
    setIsListOpen(null);
    pick(id === pickedId ? null : id);
  };
  const ids = new Set(team.map((person) => person.id));
  const command = exchange(lines, lead.id, ids);
  const own = stepsOf(lead.id);
  const finished = now.filter((person) => person.state === "done").length;
  const text = (line: TalkLine | undefined) => (line ? gist(line.text) || undefined : undefined);
  const counted = (value: RoomSteps | undefined) => (value ? `${value.done} of ${value.total} steps` : undefined);
  return (
    <section className="live" aria-label="Live team activity">
      <div className="flow">
        <p role="status">{headline(lead, now)}</p>
        <span className="flow-you">You</span>
        <div className="flow-lead" data-state={lead.state} style={{ "--hue": lead.hue } as CSSProperties}>
          <Arrow sent={text(command.sent)} back={text(command.back)} />
          <Card person={lead} now={own?.now} isPicked={picked === lead} onPick={() => choose(lead.id)}
            count={now.length ? `${finished} of ${now.length} parts done` : counted(own)} done={now.length ? finished : own?.done} total={now.length || own?.total} />
        </div>
        {steps.length > 0 && <ol aria-label="Agents">{steps.map((person) => {
          const { sent, back } = exchange(lines, person.id, NOBODY);
          const progress = stepsOf(person.id);
          // The first message to an agent holds its whole brief. The title of the work says it shorter.
          const order = !sent || sent.verb === "gave work to" ? person.detail || person.name : text(sent);
          return (
            <li key={person.id} data-state={person.state} style={{ "--hue": person.hue } as CSSProperties}>
              <Arrow sent={order} back={text(back)} />
              <div>
                <svg viewBox="0 0 22 28" aria-hidden><path d="M1 0V16Q1 26 11 26H15" /><path className="flow-dots" d="M1 0V16Q1 26 11 26H15" /><path className="flow-head" d="M14 21.5L21 26L14 30.5Z" /></svg>
                <Card person={person} now={person.state === "working" ? progress?.now : undefined} count={counted(progress)} done={progress?.done} total={progress?.total} isPicked={picked === person} onPick={() => choose(person.id)} />
              </div>
            </li>
          );
        })}</ol>}
        {earlier > 0 && <button type="button" className="flow-link" aria-expanded={isPast} onClick={() => setIsPast(!isPast)}>{isPast ? "Hide earlier work" : `Show ${earlier} from earlier`}</button>}
      </div>
      <div className="live-bar">
        <button type="button" aria-expanded={hasList} onClick={() => setIsListOpen(!hasList)}><ChevronDown aria-hidden /><b>{picked ? `Messages of ${picked.name}` : "All messages"}</b><span>{found.length}</span></button>
        {picked && picked.row !== null && <button type="button" className="flow-link" onClick={() => onOpen(picked.row!)}>Open chat</button>}
        {picked && <button type="button" className="flow-link" onClick={() => choose(picked.id)}>Show everyone</button>}
      </div>
      {hasList && (
        <ol ref={list} className="live-list" aria-label="Messages" tabIndex={0} onScroll={({ currentTarget: el }) => { isAtEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END; }}>
          {found.length > shown.length && <li className="live-earlier"><button type="button" className="flow-link" onClick={() => { isAtEnd.current = false; setLimit(limit + LINES); }}>Show earlier messages</button></li>}
          {shown.map((line) => <Line key={line.key} line={line} people={people} renderText={renderText} />)}
          {shown.length === 0 && <li className="live-empty">{picked ? `${picked.name} has not said anything yet.` : `What you and ${lead.name} say shows here. Agents join when they get work.`}</li>}
        </ol>
      )}
    </section>
  );
}
