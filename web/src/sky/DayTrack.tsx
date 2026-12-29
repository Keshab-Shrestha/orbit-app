import type { ScheduledTask } from "@orbit/contracts";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useOrbitQuery } from "../orbit/api";
import { loadAutomations } from "../orbit/automations/model";
import { systemTimeZone } from "../orbit/automations/schedule";
import { DAY, dayLanes, hourMarks, nextStart, until } from "./dayLanes";
import { Craft } from "./Craft";
import { nameHue } from "./hues";

const SHOWN = 6;

/** The next 24 hours as one track. Each schedule has a lane, and a small planet at each start. */
export function DayTrack({ tasks, zone = systemTimeZone(), keyword, isReady, onSchedule, onWorkflow }: {
  readonly tasks: readonly ScheduledTask[];
  readonly zone: string | undefined;
  readonly keyword: string;
  readonly isReady: boolean;
  readonly onSchedule: (id: string) => void;
  readonly onWorkflow: (id: string) => void;
}) {
  const query = useOrbitQuery(["workflows", "routines"], loadAutomations);
  const [now, setNow] = useState(Date.now);
  const [all, setAll] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const items = query.data?.items;
  const { lanes, isCut, later } = useMemo(() => ({
    ...dayLanes(zone, now, tasks, items ?? []),
    later: nextStart(zone, now, tasks, items ?? []),
  }), [zone, now, tasks, items]);
  const marks = useMemo(() => hourMarks(zone, now), [zone, now]);
  const time = new Intl.DateTimeFormat(undefined, { timeZone: zone, hour: "numeric", minute: "2-digit" });
  const date = new Intl.DateTimeFormat(undefined, { timeZone: zone, weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });
  const left = (at: number) => ({ left: ((at - now) / DAY) * 100 + "%" });
  const word = keyword.trim().toLowerCase();
  const found = lanes.filter((lane) => lane.name.toLowerCase().includes(word));
  const shown = all ? found : found.slice(0, SHOWN);
  const first = found[0];
  const isLoading = !isReady || query.status === "loading";
  return (
    <section className="day-track" aria-label="Next 24 hours" data-empty={!found.length || undefined}>
      <header>
        <h3>Next 24 hours</h3>
        {first && <p><b>{first.name}</b> starts {until(first.times[0]! - now)}</p>}
      </header>
      <div className="day-lanes">
        <div className="day-hours" aria-hidden>
          {marks.filter(({ hour }) => hour % 3 === 0).map(({ at, hour }) => (
            <span key={at} style={left(at)} data-midnight={hour === 0 || undefined}>{hour === 0 ? "Tomorrow" : time.format(at)}</span>
          ))}
        </div>
        <div className="day-light" aria-hidden>
          {/* Dark at midnight, bright at noon. */}
          {marks.map(({ at, hour }) => <i key={at} style={{ opacity: 0.12 + 0.88 * Math.max(0, Math.sin(((hour - 5.5) / 14) * Math.PI)) * (hour > 5 && hour < 20 ? 1 : 0) }} />)}
          <b />
        </div>
        {shown.map((lane) => (
          <button
            key={lane.source + lane.id}
            type="button"
            className="day-lane"
            aria-label={`${lane.name}. ${lane.source}. ${lane.times.length === 1 ? "Starts at " + time.format(lane.times[0]) : `${lane.times.length} starts, the first at ${time.format(lane.times[0])}`}`}
            onClick={() => (lane.source === "Schedule" ? onSchedule(lane.id) : onWorkflow(lane.id))}
          >
            <span className="day-name"><strong>{lane.name}</strong><small>{lane.source} · {time.format(lane.times[0])}{lane.times.length > 1 && ` and ${lane.times.length - 1} more`}</small></span>
            <span className="day-line" data-busy={lane.times.length > 12 || undefined} style={{ "--hue": nameHue(lane.name) } as CSSProperties}>
              {lane.times.map((at) => <i key={at} style={left(at)} title={time.format(at)}>{lane.times.length <= 12 && <Craft kind="rocket" size={28} />}</i>)}
            </span>
          </button>
        ))}
        {!found.length && (
          <p className="day-empty" role="status">
            {isLoading ? "Loading schedules…" : query.status === "error" ? "The workflow timers did not load." : lanes.length ? "No schedule matches your search." : later
              ? <><strong>Nothing starts in the next 24 hours</strong>Next is {later.name}, {date.format(later.at)}.</>
              : <><strong>A quiet day</strong>No timer is on. Make a schedule, or ask in a chat: “Send me the news every morning at 9.”</>}
          </p>
        )}
      </div>
      {(found.length > SHOWN || isCut) && (
        <footer>
          {isCut && <span>Some timers start very often. Only their first starts show.</span>}
          {found.length > SHOWN && <button type="button" className="bt-action" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${found.length - SHOWN} more`}</button>}
        </footer>
      )}
    </section>
  );
}
