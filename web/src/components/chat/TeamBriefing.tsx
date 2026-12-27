import type { EnvironmentId, ThreadId } from "@orbit/contracts";
import { PersonalSuggestions, usePersonalHints } from "../../orbit/overview/PersonalBriefing";
import {useAssistance,SuggestionControls} from "../../orbit/overview/Assistance";
import { BriefingControls } from "./BriefingSchedule";
import { useCallback, useEffect, useState } from "react";
import type { RoomMessage } from "../../orbit/helpers/goalRoomModel";
import type { TeamAssignment } from "../../orbit/helpers/teamActivity";
import { cursorFor, mergeCursor, readCursor, unread } from "../../orbit/voice/teamBriefing";
import { useVoiceActions, useVoiceTarget } from "../../orbit/voice/voiceActions";

export function TeamBriefing({ roomKey, messages, rows, inspect, replayEnabled, environmentId, managerId }: {
  environmentId?: EnvironmentId;
  managerId?: ThreadId;
  replayEnabled: boolean;
  roomKey: string;
  messages: readonly RoomMessage[];
  rows: readonly TeamAssignment[];
  inspect: (key: string) => void;
}) {
  const storageKey = "orbit.room.seen." + roomKey;
  const [cursor, setCursor] = useState(() => readCursor(storageKey));
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) setCursor(readCursor(storageKey));
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [storageKey]);
  const [open, setOpen] = useState(false);
  const setOpenBriefing = useCallback(() => setOpen(true), []);
  const [error, setError] = useState("");
  const updates = unread(messages, cursor);
  const assistance=useAssistance();
  const candidate=open&&replayEnabled?rows.find(row=>row.taskId&&!row.approval&&row.threadId&&row.needsHelp&&assistance.allowed(row.taskId,"Assignment")&&messages.some(m=>m.threadId===row.threadId)):undefined;
  const personal = usePersonalHints(assistance, {
    enabled: open && replayEnabled && !!managerId && environmentId === assistance.env && !candidate,
    thread: managerId,
    limit: 1,
  });
  const lastMessage=candidate?messages.findLast(m=>m.threadId===candidate.threadId):undefined;
  const attention = rows.filter(row => row.needsHelp || row.approval)
    .map(row => row.name + " · " + row.status);
  const summary = [...attention, updates.length + (cursor ? " new messages." : " messages in this conversation.")].join(". ");
  const [page, setPage] = useState(0);
  const last = Math.max(0, Math.ceil(updates.length / 3) - 1);
  const active = Math.min(page, last);
  const preview = updates.slice(Math.max(0, updates.length - 3 * (active + 1)), updates.length - 3 * active);
  useVoiceTarget(JSON.stringify([roomKey, open, active, open ? preview.map(message=>message.key) : []]));
  const describe = (message: RoomMessage) => message.from + " to " + message.to + ". " + message.text.slice(0, 240);
  const show = () => {
    setOpen(true);
    setPage(0);
    return [summary, ...updates.slice(-3).map(describe)].join(" ");
  };
  const markRead = () => {
    const next = cursorFor(messages);
    if (!next) return "No messages.";
    try {
      const merged = mergeCursor(readCursor(storageKey), next);
      localStorage.setItem(storageKey, JSON.stringify(merged));
      setCursor(merged);
      setOpen(false);
      setError("");
      return "Conversation marked read.";
    } catch {
      setError("Could not save your place.");
      return "Could not save your place.";
    }
  };
  useVoiceActions([
    { phrases: ["catch me up", "what changed while i was away", "summarize this conversation"], run: show },
    ...(open ? [
      ...([-1, 1] as const).flatMap(direction => {
        const next = active + direction;
        if (next < 0 || next > last) return [];
        return [{ phrases: [direction === 1 ? "older updates" : "newer updates"], run: () => {
          setPage(next);
          return updates.slice(Math.max(0, updates.length - (next + 1) * 3), updates.length - next * 3).map(describe).join(". ");
        } }];
      }),
      ...(replayEnabled ? preview.map((message,index)=>({
        phrases: ["open update " + (index+1), "replay update " + (index+1)],
        run: () => {inspect(message.key); return "Read-only replay. " + describe(message);},
      })) : []),
      { phrases: ["shorter"], run: () => summary },
      { phrases: ["read the details"], run: () => preview.map(m => m.from + ". " + m.text).join(" ") || summary },
      { phrases: ["mark conversation read"], run: markRead },
      { phrases: ["close briefing"], run: () => { setOpen(false); return "Closed"; } },
    ] : []),
  ]);
  return <div className="min-w-0 flex-1">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>Catch me up</button>
    <BriefingControls storageKey={storageKey} present={setOpenBriefing} />
    {open && <section aria-label="Conversation briefing" className="max-h-48 space-y-2 overflow-auto py-2 text-sm text-foreground">
      <p>{summary}</p>
      {candidate?.taskId&&lastMessage&&<div className="space-y-2 rounded-lg border p-2">Review {candidate.name} · {candidate.title}
       <SuggestionControls state={assistance} id={candidate.taskId} topic="Assignment" why={"The latest assignment status is "+candidate.status+". Open the last recorded message to inspect it."} follow={()=>{inspect(lastMessage.key);assistance.record(candidate.taskId!,"Assignment","Opened")}}/>
      </div>}
      {!candidate && <PersonalSuggestions compact personal={personal}/>}
      {replayEnabled && preview.length > 0 && <p className="text-xs text-muted-foreground">Say “Open update” and its number to replay it.</p>}
      {preview.map((message,index) => <button disabled={!replayEnabled} key={message.key} type="button" className="block text-left hover:underline [overflow-wrap:anywhere]"
        onClick={() => inspect(message.key)}>{index + 1}. {describe(message)}</button>)}
      {last > 0 && <div className="flex flex-wrap gap-3 text-xs">
        <button type="button" disabled={active === last} onClick={() => setPage(active + 1)}>Older updates</button>
        <span>{active + 1} of {last + 1}</span>
        <button type="button" disabled={!active} onClick={() => setPage(active - 1)}>Newer updates</button>
      </div>}
      {updates.length > 0 && <button type="button" className="underline" onClick={markRead}>Mark conversation read</button>}
      {error && <p role="alert">{error}</p>}
    </section>}
  </div>;
}
