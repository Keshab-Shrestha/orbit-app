import { useEffect, useMemo, useState } from "react";
import type { ScheduledTask } from "@orbit/contracts";
import { useOrbitQuery } from "../api";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { loadAutomations } from "./model";
import {
  nextRun,
  parseSchedule,
  systemTimeZone,
  formatNextRun,
  type ScheduleState,
} from "./schedule";

export function upcoming(state: ScheduleState, from: Date, count = 3) {
  const results: Date[] = [];
  for (let i = 0; i < count; i++) {
    const next = nextRun(state, from);
    if (!next || next <= from) break;
    results.push(next);
    from = next;
  }
  return results;
}
export function Agenda({
  keyword = "",
  showWorkflows = true,
  tasks,
  zone = systemTimeZone(),
  select,
  workflow,
}: {
  keyword?: string;
  showWorkflows?: boolean;
  tasks: readonly ScheduledTask[];
  zone?: string | undefined;
  select: (id: string) => void;
  workflow: (id: string) => void;
}) {
  const query = useOrbitQuery(["workflows", "routines"], loadAutomations);
  const [now, setNow] = useState(() => new Date());
  const [range, setRange] = useState(7);
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);
  // Resolve each midnight in the machine's zone, even on a phone in a different zone.
  const { days, tomorrow, events, truncated } = useMemo(() => {
    const day = new Intl.DateTimeFormat("sv-SE", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    const today = Date.parse(day.format(now) + "T00:00:00Z");
    function midnight(delta: number) {
      const utc = today + delta * 86400000;
      const target = new Date(utc).toISOString().slice(0, 10);
      let low = utc - 86400000,
        high = utc + 86400000;
      while (high - low > 1) {
        const mid = Math.floor((low + high) / 2);
        if (day.format(mid) < target) low = mid;
        else high = mid;
      }
      return new Date(high);
    }
    const days = Array.from({ length: range }, (_, i) => midnight(offset + i));
    const tomorrow = midnight(1);
    const windows = [...days];
    if (!days.some((d) => +d === +tomorrow)) windows.push(tomorrow);
    const events: { name: string; at: Date; id: string; source: string; day: number }[] = [];
    const truncated = new Set<number>();
    for (const [i, date] of windows.entries()) {
      const from = Math.max(+now, +date),
        until = +(windows[i + 1] && i + 1 < range
          ? windows[i + 1]!
          : midnight(i === range ? 2 : offset + i + 1));
      function add(
        name: string,
        id: string,
        source: string,
        first: Date | null,
        next: (date: Date) => Date | null,
      ) {
        let at = first;
        for (let n = 0; at && +at >= from && +at < until; n++) {
          if (n === 4) {
            truncated.add(+date);
            break;
          }
          events.push({ name, id, source, at, day: +date });
          const later = next(at);
          if (!later || later <= at) break;
          at = later;
        }
      }
      for (const task of tasks) {
        if (!task.enabled || task.blockedByPolicy || !task.nextRunAt) continue;
        const rule = task.schedule;
        const at = new Date(task.nextRunAt);
        if (+at >= until) continue;
        if (rule.type === "interval" && rule.everyMs > 0) {
          const skip = Math.max(0, Math.ceil((from - Number(at)) / rule.everyMs));
          add(
            task.title,
            task.id,
            "Schedule",
            new Date(+at + skip * rule.everyMs),
            (d) => new Date(+d + rule.everyMs),
          );
        } else if (rule.type === "fixed_time") {
          const state: ScheduleState = {
            ...parseSchedule("Every day at " + rule.timeOfDay, zone),
            freq: rule.weekdays?.length ? "weekly" : "daily",
            days: rule.weekdays ?? [],
            time: rule.timeOfDay,
            advanced: null,
          };
          add(
            task.title,
            task.id,
            "Schedule",
            +at >= from ? at : nextRun(state, new Date(from - 1)),
            () => null,
          );
        } else add(task.title, task.id, "Schedule", at, () => null);
      }
      for (const item of query.data?.items ?? []) {
        if (!showWorkflows) continue;
        const trigger = item.workflow.trigger;
        if (!item.enabled || trigger.kind !== "schedule") continue;
        const state = parseSchedule(trigger.every, zone);
        add(item.name, item.id, "Workflow", nextRun(state, new Date(from - 1)), (d) =>
          nextRun(state, d),
        );
      }
    }
    events.sort((a, b) => +a.at - +b.at);
    return { events, days, tomorrow, truncated };
  }, [tasks, zone, query.data, now, range, offset, showWorkflows]);
  // Filtering must not erase an overlap with another enabled timer.
  const term = keyword.trim().toLowerCase();
  const matches = (event: (typeof events)[number]) => event.name.toLowerCase().includes(term);
  const period = events.filter((e) => days.some((d) => +d === e.day));
  const current = period.filter(matches);
  const describe = (rows: typeof events) =>
    rows
      .slice(0, 10)
      .map((e) => e.name + ". " + formatNextRun(e.at, zone))
      .join(". ") +
      (rows.length > 10 ? ". And " + (rows.length - 10) + " more." : "") +
      (rows.some((e) => truncated.has(e.day)) ? " High frequency runs are abbreviated." : "") ||
    "No upcoming runs in this preview.";
  const counts = new Map<number, number>();
  const slot = (e: (typeof events)[number]) => Math.floor(+e.at / 60000);
  for (const e of period) counts.set(slot(e), (counts.get(slot(e)) ?? 0) + 1);
  const overlaps = current.filter((e) => counts.get(slot(e))! > 1);
  const open = (e: (typeof events)[number]) =>
    e.source === "Workflow" ? workflow(e.id) : select(e.id);
  const change = (length: number) => {
    setOffset(0);
    setRange(length);
    return length + " day preview";
  };
  useVoiceTarget(JSON.stringify([offset, range, current.map((e) => [e.id, +e.at])]));
  useVoiceActions([
    { phrases: ["read agenda", "read upcoming runs"], run: () => describe(current) },
    {
      phrases: ["read schedule conflicts", "read overlapping runs"],
      run: () => (overlaps.length ? describe(overlaps) : "No simultaneous starts in the preview."),
    },
    { phrases: ["show monthly calendar"], run: () => change(30) },
    {
      phrases: ["next calendar period"],
      run: () => {
        setOffset(offset + range);
        return "Moved forward " + range + " days.";
      },
    },
    {
      phrases: ["previous calendar period"],
      run: () => {
        setOffset(Math.max(0, offset - range));
        return "Showing the earlier period.";
      },
    },
    ...current.map((e, i) => ({
      phrases: ["open calendar event " + (i + 1)],
      run: () => {
        open(e);
        return e.name;
      },
    })),
    { phrases: ["show weekly calendar"], run: () => change(7) },
    { phrases: ["show today's calendar"], run: () => change(1) },
    {
      phrases: ["what runs tomorrow"],
      run: () => {
        setRange(1);
        setOffset(1);
        return describe(events.filter((e) => e.day === +tomorrow && matches(e)));
      },
    },
  ]);
  return (
    <section data-liquid-panel="" className="space-y-3 rounded-(--surface-radius) border bg-card p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="mr-auto text-sm">Upcoming runs · {zone}</strong>
        <button
          disabled={!offset}
          onClick={() => setOffset(Math.max(0, offset - range))}
          aria-label="Previous period"
        >
          ‹
        </button>
        <button onClick={() => setOffset(0)}>Today</button>
        <button onClick={() => setOffset(offset + range)} aria-label="Next period">
          ›
        </button>
        <select
          aria-label="Calendar range"
          className="rounded bg-muted p-1"
          value={range}
          onChange={(e) => change(Number(e.target.value))}
        >
          <option value={1}>Day</option>
          <option value={7}>Week</option>
          <option value={30}>30 days</option>
        </select>
      </div>
      <div className="grid grid-cols-1 gap-1 sm:grid-cols-[repeat(auto-fit,minmax(105px,1fr))]">
        {days.map((d) => (
          <div key={d.toISOString()} className="min-w-0 space-y-1 rounded-md bg-muted/50 p-2">
            <div className="text-muted-foreground">
              {d.toLocaleDateString(undefined, {
                timeZone: zone,
                weekday: "short",
                month: "short",
                day: "numeric",
              })}
            </div>
            {truncated.has(+d) && <span>First four per timer</span>}
            {current
              .filter((e) => +d === e.day)
              .map((e) => (
                <button
                  key={e.source + e.id + e.at.getTime()}
                  className="block w-full rounded border-l-2 border-primary bg-primary/10 p-1.5 text-left hover:bg-primary/20"
                  onClick={() => open(e)}
                >
                  <span className="block">
                    {e.at.toLocaleTimeString(undefined, {
                      timeZone: zone,
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                  <span className="block truncate" title={e.name}>
                    {truncated.has(+d) && <span>First four per timer</span>}
                    {current.indexOf(e) + 1} · {e.name}
                  </span>
                  {counts.get(slot(e))! > 1 && <span className="text-amber-600">Same minute</span>}
                </button>
              ))}
          </div>
        ))}
      </div>
      {query.status === "error" && <p role="alert">Workflow timing unavailable.</p>}
      <p className="text-muted-foreground">
        Projected times. Only enabled timers with a known next run appear here.
      </p>
    </section>
  );
}
