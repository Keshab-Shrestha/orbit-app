import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { craftKind } from "../../sky/craftKind";
import { nameHue } from "../../sky/hues";
import { BotFace, Face } from "./BotFace";
import { DESK_WORDS, needsOwner, roomRank, type Crew, type Desk, type DeskState, type Room } from "./crewModel";
import { openTeam } from "./openTeam";
import type { Bot } from "./useBots";
import "./crew.css";

/** The server takes this many helpers on one project. */
const HELPERS_MAX = 10;

export interface CrewActions {
  /** Shows the details of a bot, by its id. */
  readonly openBot: (manager: string) => void;
  readonly openWorker: (agent: string) => void;
  readonly talk: (project: string) => void;
  /** False for a name that the search does not find. */
  readonly isFound: (name: string) => boolean;
}

const Mark = ({ state }: { readonly state: DeskState }) => (state === "idle" ? null : <i className="desk-mark" data-state={state} aria-hidden>{needsOwner(state) ? "!" : ""}</i>);
const moodOf = (state: DeskState) => (state === "working" ? "working" : "still");

function Seat({ face, name, detail, state, looks, isDim, onClick }: {
  readonly face: ReactNode; readonly name: string; readonly detail: string; readonly state: DeskState;
  /** Bots look down at the workers, and workers look up at the bots. */
  readonly looks?: "down" | "up"; readonly isDim: boolean; readonly onClick: (() => void) | undefined;
}) {
  return (
    <li>
      <button type="button" className="seat" data-state={state} data-looks={looks} data-dim={isDim || undefined} disabled={!onClick} onClick={onClick} title={`${name}. ${detail}`}>
        <span className="seat-face">{face}<Mark state={state} /></span>
        <b>{name}</b>
        <small>{detail}</small>
        {state !== "idle" && <small data-state={state}>{DESK_WORDS[state]}</small>}
      </button>
    </li>
  );
}

const WorkerSeat = ({ desk, looks, actions }: { readonly desk: Desk; readonly looks?: "up"; readonly actions: CrewActions }) => (
  <Seat face={<Face kind={craftKind(desk.role)} hue={nameHue(desk.name)} size={34} mood={moodOf(desk.state)} />} name={desk.name} detail={desk.detail} state={desk.state}
    {...(looks ? { looks } : {})} isDim={!actions.isFound(desk.name)} onClick={desk.agent === null ? undefined : () => actions.openWorker(desk.agent!)} />
);

const roomWord = (room: Room): string => {
  if (room.plans > 0) return room.plans === 1 ? "A plan waits for you" : `${room.plans} plans wait for you`;
  const states = [...room.desks, ...room.helpers].map((row) => row.state);
  const count = (test: (state: DeskState) => boolean) => states.filter(test).length;
  if (count(needsOwner)) return `${count(needsOwner)} stopped`;
  if (count((state) => state === "working")) return `${count((state) => state === "working")} working`;
  return count((state) => state === "next") ? "Work is queued" : "Quiet";
};

function RoomView({ room, actions }: { readonly room: Room; readonly actions: CrewActions }) {
  const { bot, lead, helpers, desks } = room;
  const rank = roomRank(room);
  return (
    <section className="room" aria-label={`Room of ${bot.projectName}`} data-state={rank === 0 ? "waiting" : rank === 1 ? "working" : undefined}>
      <header>
        <h3 title={bot.projectName}>{bot.projectName}</h3>
        <small data-state={rank === 0 ? "waiting" : rank === 1 ? "working" : undefined}>{roomWord(room)}</small>
        <Button size="orbit" variant="ghost" aria-label={`Talk to ${bot.name}`} onClick={() => actions.talk(bot.project)}>Talk</Button>
      </header>
      <ul className="room-bots" aria-label="Bots">
        <Seat face={<BotFace bot={bot} size={52} mood={rank === 1 ? "working" : "awake"} />} name={bot.name} detail="Lead" state="idle" looks="down" isDim={!actions.isFound(bot.name)} onClick={lead && (() => actions.openBot(lead.id))} />
        {helpers.map(({ manager, state }) => (
          <Seat key={manager.id} face={<Face kind="bot" hue={nameHue(manager.name)} size={38} mood={moodOf(state)} />} name={manager.name} detail="Helper" state={state} looks="down"
            isDim={!actions.isFound(manager.name)} onClick={() => actions.openBot(manager.id)} />
        ))}
        {helpers.length < HELPERS_MAX && <li><button type="button" className="seat seat-add" onClick={() => openTeam(bot.project)}><span aria-hidden>+</span><small>Add helper</small></button></li>}
      </ul>
      {desks.length === 0 ? <p className="room-empty">No one is at work here</p>
        : <ul className="room-desks" aria-label="Workers">{desks.map((desk) => <WorkerSeat key={desk.agent ?? desk.name} desk={desk} looks="up" actions={actions} />)}</ul>}
    </section>
  );
}

/** The office from above. Each project is a room, and whoever has no work sits in the lounge. */
export function CrewBoard({ crew, bots, actions }: { readonly crew: Crew; readonly bots: ReadonlyArray<Bot>; readonly actions: CrewActions }) {
  const { rooms, elsewhere, free, freeBots } = crew;
  return (
    <div className="floor" aria-label="Office">
      {bots.length === 0 && <p className="room-empty">Add a project in Chats, and it gets a room here.</p>}
      <div className="floor-rooms">{rooms.toSorted((a, b) => roomRank(a) - roomRank(b)).map((room) => <RoomView key={room.bot.project} room={room} actions={actions} />)}</div>
      {elsewhere.length > 0 && (
        <section className="room" aria-label="Other work">
          <header><h3>Other work</h3><small>Tasks outside a project room</small></header>
          <ul className="room-desks">{elsewhere.map((desk) => <WorkerSeat key={desk.agent} desk={desk} actions={actions} />)}</ul>
        </section>
      )}
      <section className="room lounge" aria-label="Lounge">
        <header><h3>Lounge</h3><small>{free.length + freeBots.length} free</small></header>
        {free.length + freeBots.length === 0 ? <p className="room-empty">Everyone is at work</p> : (
          <ul className="room-desks">
            {freeBots.map((manager) => <Seat key={manager.id} face={<Face kind="bot" hue={nameHue(manager.name)} size={38} />} name={manager.name} detail="No project" state="idle" isDim={!actions.isFound(manager.name)} onClick={() => actions.openBot(manager.id)} />)}
            {free.map((desk) => <WorkerSeat key={desk.agent} desk={desk} actions={actions} />)}
          </ul>
        )}
      </section>
    </div>
  );
}
