import { useEffect, useState } from "react";
import type { RoomMessage } from "../../orbit/helpers/goalRoomModel";
import { useVoiceActions, useVoiceTarget } from "../../orbit/voice/voiceActions";

// Pin the opening revision only for this replay. Never persist event contents.
// Drop deleted, edited or reassigned entries instead of presenting new text as history.
export function TeamReplay({ keys, messages, needsHelp, exit, initial }: {
  initial: number;
  keys: readonly string[];
  messages: readonly RoomMessage[];
  needsHelp: number;
  exit: () => void;
}) {
  const [filter, setFilter] = useState<string | null>(null);
  const [requested, setPosition] = useState(initial);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [opening] = useState(() => new Map(messages.map(message => [message.key, { ...message }])));
  const byId = new Map<string, RoomMessage>();
  for (const message of messages) {
    const before = opening.get(message.key);
    if (before && before.threadId === message.threadId && before.at === message.at &&
        before.text === message.text && before.kind === message.kind &&
        before.senderThreadId === message.senderThreadId && before.receiverThreadId === message.receiverThreadId)
      byId.set(message.key, before);
  }
  const participants = new Map<string, string>();
  for (const key of keys) {
    const event = byId.get(key);
    if (event?.senderThreadId) participants.set(event.senderThreadId, event.from);
    if (event?.receiverThreadId) participants.set(event.receiverThreadId, event.to);
  }
  const timeline = filter === null ? keys : keys.filter(key => {
    const event = byId.get(key);
    return event?.senderThreadId === filter || event?.receiverThreadId === filter;
  });
  const position = Math.min(Math.max(0, requested), Math.max(0, timeline.length - 1));
  const current = byId.get(timeline[position]!);
  const select = (id: string | null) => {
    setPlaying(false);
    setPosition(0);
    setFilter(id);
    return id ? "Showing " + participants.get(id) : "All participants";
  };
  const live = new Set(keys);
  const incoming = messages.filter(message => !live.has(message.key)).length;
  const last = Math.max(0, timeline.length - 1);
  useVoiceTarget(JSON.stringify([filter, timeline[position], current?.at, [...participants.keys()]]));
  const nextDecision = timeline.findIndex((key, i) => i > position && byId.get(key)?.kind === "decision");
  const previousDecision = timeline.slice(0, position).findLastIndex(key => byId.get(key)?.kind === "decision");
  const nextChange = timeline.findIndex((key, i) => i > position && byId.get(key)?.kind === "change");
  const previousChange = timeline.slice(0, position).findLastIndex(key => byId.get(key)?.kind === "change");
  const nextHandoff = timeline.findIndex((key, i) => i > position && byId.get(key)?.kind === "assigned");
  const previous = timeline.slice(0, position).findLastIndex(key => byId.get(key)?.kind === "assigned");
  const move = (next: number) => {
    setPlaying(false);
    if (next < 0 || next > last) return "No more events in this direction.";
    setPosition(next);
    const event = byId.get(timeline[next]!);
    return event ? event.from + " to " + event.to + ". " + event.text : "Event unavailable.";
  };
  useEffect(() => {
    if (!playing || position >= last || !current) return;
    const timer = setTimeout(() => {
      setPosition(position + 1);
      if (position + 1 === last) setPlaying(false);
    }, 4000 / speed);
    return () => clearTimeout(timer);
  }, [playing, position, speed, last, current]);
  useEffect(() => {
    const pause = () => { if (document.hidden) setPlaying(false); };
    document.addEventListener("visibilitychange",pause);
    return () => document.removeEventListener("visibilitychange",pause);
  }, []);
  if (playing && (!current || position === last)) setPlaying(false);
  const start = Math.max(0, Math.min(position - 3, timeline.length - 7));
  const labels = { assigned: "Handoff", decision: "Decision request", change: "Workspace", owner: "Owner", said: "Reply" };
  useVoiceActions([
    { phrases: ["first event", "start of replay"], run: () => move(0) },
    { phrases: ["last event", "end of replay"], run: () => move(last) },
    { phrases: ["show event"], prefix: "show event", run: number => {
      const match = number.match(/^(\d+)[.!?]?$/);
      return match ? move(Number(match[1]) - 1) : "Say show event followed by its number.";
    } },
    { phrases: ["next decision", "jump to decision", "jump to the next decision"], run: () => move(nextDecision) },
    { phrases: ["previous decision", "last decision before this"], run: () => move(previousDecision) },
    { phrases: ["read replay participants"], run: () => Array.from(participants.values(), (name,i) => (i+1) + ". " + name).join(". ") || "No participants available." },
    { phrases: ["previous change","previous evidence"], run: () => move(previousChange) },
    { phrases: ["next change", "next evidence"], run: () => move(nextChange) },
    { phrases: ["read replay status", "where am i"], run: () =>
      "Read only. " + (current ? new Date(current.at).toLocaleString() + ". " + current.text : "Event unavailable.") +
      " Live team. " + needsHelp + " need help." },
    { phrases: ["show all participants", "clear replay filter"], run: () => select(null) },
    ...Array.from(participants, ([id, name], i) => ({
      phrases: ["filter replay by " + name, "show participant " + (i + 1)], run: () => select(id),
    })),
    { phrases: ["next handoff"], run: () => move(nextHandoff) },
    { phrases: ["return to live", "exit replay"], run: () => { exit(); return "Live team conversation"; } },
    { phrases: ["next event"], run: () => move(position + 1) },
    { phrases: ["previous event"], run: () => move(position - 1) },
    { phrases: ["previous handoff"], run: () => move(previous) },
    { phrases: ["read this event"], run: () => move(position) },
    { phrases: ["pause replay"], run: () => { setPlaying(false); return "Replay paused"; } },
    { phrases: ["play replay"], run: () => {
      if (!current) return "Event unavailable.";
      if (position === last) return "End of replay";
      setPlaying(true);
      return "Playing";
    } },
    ...[0.5, 1, 2].map(rate => ({
      phrases: ["replay speed " + rate, rate===0.5?"half speed":rate===1?"normal speed":"double speed"], run: () => { setSpeed(rate); return "Speed " + rate; },
    })),
  ], true);
  return (
    <section aria-label="Conversation replay" className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4 text-sm">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <strong>Replay · Read only</strong>
        <button type="button" className="rounded-md border px-2 py-1" onClick={exit}>Return to live</button>
      </header>
      <p role="status" className="text-muted-foreground">Live · {needsHelp} need help · {incoming} new messages</p>
      <select aria-label="Replay participant" className="rounded-md border bg-background p-2"
        value={filter ?? ""} onChange={event => select(event.target.value || null)}>
        <option value="">All participants</option>
        {filter && !participants.has(filter) && <option value={filter}>Participant unavailable</option>}
        {Array.from(participants, ([id, name], i) => <option key={id} value={id}>{i + 1} · {name}</option>)}
      </select>
      <input aria-valuetext={current ? "Event " + (position+1) + " of " + timeline.length + ". " + labels[current.kind] : "Event unavailable"} className="w-full accent-primary" type="range" aria-label="Replay event" min={0} max={last} value={position}
        onChange={event => move(event.currentTarget.valueAsNumber)} />
      <div className="flex flex-wrap items-center gap-1 [&_button]:rounded-md [&_button]:px-2 [&_button]:py-1.5 [&_button:hover]:bg-muted [&_button:disabled]:opacity-40">
        {previousDecision >= 0 && <button type="button" className="border" onClick={() => move(previousDecision)}>Previous decision</button>}
        {nextDecision >= 0 && <button type="button" className="border" onClick={() => move(nextDecision)}>Next decision</button>}
        {previousChange >= 0 && <button type="button" className="border" onClick={() => move(previousChange)}>Previous change</button>}
        {nextHandoff >= 0 && <button type="button" className="border" onClick={() => move(nextHandoff)}>Next handoff</button>}
        {nextChange >= 0 && <button type="button" className="border" onClick={() => move(nextChange)}>Next change</button>}
        {previous >= 0 && <button type="button" className="border" onClick={() => move(previous)}>Previous handoff</button>}
        <button type="button" disabled={!position} onClick={() => move(position - 1)}>Back</button>
        <button type="button" disabled={!current || position === last} onClick={() => setPlaying(!playing)}>{playing ? "Pause" : "Play"}</button>
        <button type="button" disabled={position === last} onClick={() => move(position + 1)}>Next</button>
        <select aria-label="Replay speed" value={speed} onChange={event => setSpeed(Number(event.target.value))}>
          {[0.5, 1, 2].map(rate => <option value={rate} key={rate}>{rate}×</option>)}
        </select>
      </div>
      <div className="rounded-xl border bg-muted/30 p-3.5 space-y-2">
      <p className="tabular-nums text-xs text-muted-foreground">{timeline.length ? position + 1 : 0} of {timeline.length} · {current ? new Date(current.at).toLocaleString() : "Event unavailable"}</p>
      {current && <>
        {current.kind === "decision" && <p className="text-xs text-muted-foreground">Historical request · Check live status for the outcome</p>}
        <strong className="block text-base [overflow-wrap:anywhere]">{current.from} → {current.to}</strong>
        <p className="whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">{current.text}</p>
      </>}
      </div>
      {timeline.length > 1 && <nav aria-label="Replay timeline" className="mt-1">
        <h4 className="mb-2 font-medium">Timeline</h4>
        <ol className="ml-2 border-l pl-3">
          {timeline.slice(start, start + 7).map((key, offset) => {
            const event = byId.get(key);
            const index = start + offset;
            return <li key={key} className="relative py-0.5">
              <span aria-hidden className={"absolute -left-[17px] top-4 size-2 rounded-full " +
                (index === position ? "bg-primary" : "border bg-background")} />
              <button type="button" aria-current={index === position ? "step" : undefined}
                className="grid w-full grid-cols-[auto_1fr_auto] items-baseline gap-2 rounded-lg px-2 py-2 text-left hover:bg-muted aria-current:bg-muted focus-visible:outline-ring"
                disabled={!event} onClick={() => move(index)}>
                <span className="text-xs tabular-nums text-muted-foreground">{index + 1}</span>
                <span className="truncate">{event ? labels[event.kind] + " · " + event.from : "Unavailable"}</span>
                {event && <time className="text-xs tabular-nums text-muted-foreground">{new Date(event.at).toLocaleTimeString()}</time>}
              </button>
            </li>;
          })}
        </ol>
      </nav>}
    </section>
  );
}
