import { useEffect, useState } from "react";
import { isQuiet, quietHours } from "../../orbit/voice/narration";
import { clockTime, dueBriefing, noSchedule, readSchedule, type BriefingSchedule } from "../../orbit/voice/teamBriefing";
import { useVoiceActions } from "../../orbit/voice/voiceActions";

export function BriefingControls({ storageKey, present }: { storageKey: string; present: () => void }) {
  const key = storageKey + ".schedule";
  const [schedule, setSchedule] = useState(() => readSchedule(key));
  const [time, setTime] = useState(schedule.daily ?? "09:00");
  const [error, setError] = useState("");
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const enabled = Boolean(schedule.daily || schedule.remindAt);
  const save = (next: BriefingSchedule) => {
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setSchedule(next);
      setError("");
      return true;
    } catch {
      setError("Couldn't save this schedule.");
      return false;
    }
  };
  const daily = (when: string) => {
    const value = clockTime(when);
    if (!value) return "Give a 24-hour time such as 09:30.";
    setTime(value);
    return save({ ...schedule, daily: value, paused: false }) ?
      "Daily in this conversation at " + value + " " + zone : "Schedule unavailable.";
  };
  const snooze = () => save({ ...schedule, paused: false, remindAt: Date.now() + 15 * 60_000 }) ?
    "Reminder in this conversation in fifteen minutes." : "Reminder unavailable.";
  const pause = () => save({ ...schedule, paused: !schedule.paused }) ?
    schedule.paused ? "Briefings resumed." : "Briefings paused." : "Schedule unavailable.";
  const cancel = () => save(noSchedule) ? "Schedule canceled." : "Could not cancel.";
  useVoiceActions([
    { phrases: ["read briefing schedule", "when is my briefing"], run: () => [
      schedule.paused ? "Paused." : enabled ? "Scheduled." : "No schedule.",
      schedule.daily ? "Daily at " + schedule.daily + "." : "",
      schedule.remindAt ? "Reminder at " + new Date(schedule.remindAt).toLocaleString() : "",
      zone + ". In this conversation when open and focused.",
      quietHours() ? "Quiet from ten PM to eight AM." : "Quiet hours off.",
    ].filter(Boolean).join(" ") },
    { phrases: ["remind me later"], run: snooze },
    { phrases: ["schedule briefing at"], prefix: "schedule briefing at", run: daily },
    ...(enabled ? [
      { phrases: [schedule.paused ? "resume briefings" : "pause briefings"], run: pause },
      { phrases: ["cancel briefing schedule"], run: cancel },
    ] : []),
  ]);
  useEffect(() => {
    const check = () => {
      if (document.hidden || !document.hasFocus()) return;
      const now = new Date();
      const next = dueBriefing(readSchedule(key), now, isQuiet(quietHours(), now.getHours()));
      if (next && save(next)) present();
    };
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) {
        const saved = readSchedule(key);
        setSchedule(saved);
        setTime(saved.daily ?? "09:00");
      }
    };
    window.addEventListener("storage", sync);
    window.addEventListener("focus", check);
    check();
    const timer = setInterval(check, 30_000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("storage", sync);
      window.removeEventListener("focus", check);
    };
  }, [key, present]);
  return <details className="py-1">
    <summary className="cursor-pointer">{schedule.paused ? "Paused" : enabled ? "Scheduled" : "Schedule"}</summary>
    <p>Show the briefing in this conversation when open and focused. Uses {zone} and respects quiet hours.</p>
    {schedule.daily && <p>Daily · {schedule.daily}</p>}
    {schedule.remindAt && <p>Reminder · {new Date(schedule.remindAt).toLocaleString()}</p>}
    <div className="flex flex-wrap items-center gap-2 py-1 [&_button]:underline">
      <input aria-label="Daily briefing time" type="time" value={time} onChange={event => setTime(event.target.value)} />
      <button type="button" disabled={!time} onClick={() => daily(time)}>Set daily</button>
      <button type="button" onClick={snooze}>Remind in 15 min</button>
      {enabled && <>
        <button type="button" onClick={pause}>{schedule.paused ? "Resume" : "Pause"}</button>
        <button type="button" onClick={cancel}>Cancel schedule</button>
      </>}
    </div>
    {error && <p role="alert">{error}</p>}
  </details>;
}
