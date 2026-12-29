import type { ScheduledTask } from "@orbit/contracts";
import { dateKey, dayEvents, shift, type CalendarEvent } from "../orbit/automations/calendarModel";
import type { AutomationItem } from "../orbit/automations/model";
import { nextRun, parseSchedule } from "../orbit/automations/schedule";

const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** Runs of one timer in one calendar day. A faster timer shows its first runs only. */
const LIMIT = 96;

export interface Lane { readonly id: string; readonly name: string; readonly source: CalendarEvent["source"]; readonly times: number[] }

/** Each timer that starts in the 24 hours after `now`, the earliest first. */
export function dayLanes(zone: string, now: number, tasks: readonly ScheduledTask[], items: readonly AutomationItem[]) {
  const today = dateKey(now, zone);
  const days = [today, shift(today, 1)].map((day) => dayEvents(day, zone, now, tasks, items, LIMIT));
  const lanes = new Map<string, Lane>();
  for (const { recorded, at, id, name, source } of days.flatMap((day) => day.events)) {
    if (recorded || at < now || at >= now + DAY) continue;
    const key = source + id;
    const lane = lanes.get(key);
    if (lane) lane.times.push(at);
    else lanes.set(key, { id, name, source, times: [at] });
  }
  return { lanes: [...lanes.values()], isCut: days.some((day) => day.more) };
}

/** The first start of any timer, for an empty day. */
export function nextStart(zone: string, now: number, tasks: readonly ScheduledTask[], items: readonly AutomationItem[]) {
  const starts = [
    ...tasks.flatMap((task) => (task.enabled && !task.blockedByPolicy && task.nextRunAt ? [{ name: task.title, at: Date.parse(task.nextRunAt) }] : [])),
    ...items.flatMap(({ enabled, name, workflow: { trigger } }) => {
      const at = enabled && trigger.kind === "schedule" ? nextRun(parseSchedule(trigger.every, zone), new Date(now)) : null;
      return at ? [{ name, at: at.getTime() }] : [];
    }),
  ];
  return starts.filter(({ at }) => at >= now).toSorted((a, b) => a.at - b.at)[0] ?? null;
}

/** The whole hours in the next 24, in the time of the machine. Some zones are not a whole hour from UTC. */
export function hourMarks(zone: string, now: number) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const first = Math.floor(now / 60_000) * 60_000 + (60 - read("minute")) * 60_000;
  return Array.from({ length: 24 }, (_, index) => ({ at: first + index * HOUR, hour: (read("hour") + 1 + index) % 24 }));
}

/** "in 5 min", "in 2 h 10 min". */
export function until(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `in ${minutes} min`;
  const rest = minutes % 60;
  return `in ${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`;
}
