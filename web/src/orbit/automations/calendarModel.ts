import * as DateTime from "effect/DateTime";
import type { ScheduledTask } from "@orbit/contracts";
import type { AutomationItem } from "./model";
import { nextRun, parseSchedule } from "./schedule";

export type CalendarEvent = {
  id: string;
  name: string;
  source: "Schedule" | "Workflow";
  at: number;
  recorded?: string;
};

export function dateKey(date: Date | number, zone: string) {
  return DateTime.formatIsoDate(DateTime.makeZonedUnsafe(date, { timeZone: zone }));
}

// Civil dates are keys, independent of both the browser zone and 23/25-hour days.
export const civil = (key: string) => new Date(key + "T00:00:00Z");
const keyOf = (date: Date) => date.toISOString().slice(0, 10);
export const validDay = (key: string) =>
  /^[1-9]\d{3}-\d\d-\d\d$/.test(key) && Number.isFinite(+civil(key)) && keyOf(civil(key)) === key;

export function shift(key: string, days: number, months = 0) {
  const date = civil(key);
  const original = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + months, 1);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0));
  date.setUTCDate(Math.min(original, last.getUTCDate()) + days);
  return date.toISOString().split("T")[0]!;
}

export function calendarDays(selected: string, weekly: boolean) {
  const first = weekly ? selected : selected.slice(0, 8) + "01";
  const offset = civil(first).getUTCDay();
  const last = civil(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const count = weekly ? 7 : Math.ceil((offset + last.getUTCDate()) / 7) * 7;
  return Array.from({ length: count }, (_, i) => shift(first, i - offset));
}

function wallClock(key: string, time: string, zone: string) {
  return DateTime.makeZonedUnsafe(key + "T" + time + ":00Z", {
    timeZone: zone,
    adjustForTimeZone: true,
  });
}

export function oneOffAt(key: string, time: string, zone: string) {
  if (!validDay(key) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const local = DateTime.formatIsoOffset(wallClock(key, time, zone));
  // Reject a nonexistent local time in a spring-forward gap.
  return local.startsWith(key + "T" + time) ? local : null;
}

export function draftTime(day: string, now: number, zone: string) {
  const tomorrow = DateTime.toDateUtc(wallClock(shift(day, 1), "00:00", zone));
  const nextMinute = (Math.floor(now / 60000) + 1) * 60000;
  if (nextMinute >= +tomorrow) return null;
  if (day > dateKey(now, zone)) return "09:00";
  const at = Math.min(nextMinute + 14 * 60000, +tomorrow - 60000);
  return DateTime.formatIsoZoned(DateTime.makeZonedUnsafe(at, { timeZone: zone })).slice(11, 16);
}

export function dayEvents(
  day: string,
  zone: string,
  now: number,
  tasks: readonly ScheduledTask[],
  items: readonly AutomationItem[],
  limit: number,
) {
  const start = +DateTime.toDateUtc(wallClock(day, "00:00", zone));
  const end = +DateTime.toDateUtc(wallClock(shift(day, 1), "00:00", zone));
  const from = Math.max(start, now);
  const events: CalendarEvent[] = [];
  let more = false;
  type Timer = Pick<CalendarEvent, "source" | "name" | "id">;
  function record(timer: Timer, stamp: string | null, recorded: string) {
    if (!stamp) return;
    const at = Date.parse(stamp);
    if (at >= start && at < end) events.push({ ...timer, at, recorded });
  }
  function project(timer: Timer, first: number, next?: (at: number) => number) {
    let at = first;
    for (let i = 0; at >= from && at < end; i++) {
      if (i === limit) {
        more = true;
        break;
      }
      events.push({ ...timer, at });
      if (!next) break;
      const later = next(at);
      if (!(later > at)) break;
      at = later;
    }
  }
  for (const task of tasks) {
    const timer = { source: "Schedule", id: task.id, name: task.title } as const;
    record(timer, task.lastRunAt, task.lastRunStatus);
    if (from >= end || !task.enabled || task.blockedByPolicy || !task.nextRunAt) continue;
    const first = Date.parse(task.nextRunAt);
    const rule = task.schedule;
    if (first >= end || rule.type === "webhook") continue;
    if (rule.type === "interval" && rule.everyMs > 0) {
      const skip = Math.max(0, Math.ceil((from - first) / rule.everyMs));
      project(timer, first + skip * rule.everyMs, (at) => at + rule.everyMs);
    } else if (rule.type === "fixed_time" && first < start) {
      if (rule.weekdays?.length && !rule.weekdays.includes(civil(day).getUTCDay())) continue;
      project(timer, +DateTime.toDateUtc(wallClock(day, rule.timeOfDay.padStart(5, "0"), zone)));
    } else project(timer, first);
  }
  for (const item of items) {
    const { trigger, lastRunAt } = item.workflow;
    if (trigger.kind !== "schedule") continue;
    const timer = { source: "Workflow", id: item.id, name: item.name } as const;
    if (item.history?.length) {
      for (const row of item.history) record(timer, row.startedAt, row.result);
    } else record(timer, lastRunAt, item.lastResult ?? "recorded");
    if (from >= end || !item.enabled) continue;
    const state = parseSchedule(trigger.every, zone);
    const following = (at: number) => nextRun(state, new Date(at))?.getTime() ?? NaN;
    project(timer, following(from - 1), following);
  }
  return { events: events.sort((a, b) => a.at - b.at), more };
}
