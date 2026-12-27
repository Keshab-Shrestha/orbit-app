import {macDesktop} from "../../lib/macDefaults";
import type { ScheduledTask } from "@orbit/contracts";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { useOrbitQuery } from "../api";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { loadAutomations } from "./model";
import { DAY_NAMES, systemTimeZone } from "./schedule";
import {
  calendarDays,
  civil,
  dateKey,
  dayEvents,
  draftTime,
  shift,
  validDay,
  type CalendarEvent,
} from "./calendarModel";

const outcome = (event: CalendarEvent) => {
  switch (event.recorded) {
    case undefined:
      return "Upcoming";
    case "ok":
    case "succeeded":
      return "Completed";
    case "active":
    case "running":
      return "Running";
    case "failed":
      return "Failed";
    case "skipped":
      return "Skipped";
    default:
      return "Recorded";
  }
};
const dayLabel = (day: string) =>
  civil(day).toLocaleDateString(undefined, {
    timeZone: "UTC",
    weekday: "short",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
const slot = (event: CalendarEvent) => Math.floor(event.at / 60000);
const nav =
  "grid size-8 place-items-center rounded-md hover:bg-muted focus-visible:ring-2 [&>svg]:size-4";

export function ScheduleCalendar({
  tasks,
  zone = systemTimeZone(),
  keyword,
  select,
  workflow,
  create,
  pending,
  failed,
}: {
  tasks: readonly ScheduledTask[];
  zone?: string | undefined;
  keyword: string;
  select: (id: string) => void;
  workflow: (id: string) => void;
  create: ((day: string, time: string) => void) | null;
  pending: boolean;
  failed: boolean;
}) {
  const query = useOrbitQuery(["workflows", "routines"], loadAutomations);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const today = dateKey(now, zone);
  const [picked, setPicked] = useState<string | null>(null);
  const selected = picked ?? today;
  const [weekly, setWeekly] = useState(false);
  const [limit, setLimit] = useState(12);
  const search = keyword.trim().toLowerCase();
  const days = useMemo(() => calendarDays(selected, weekly), [selected, weekly]);
  const tomorrow = shift(today, 1);
  const calendar = useMemo(() => {
    const windows = new Set([...days, tomorrow]);
    return new Map(
      Array.from(windows, (key) => {
        const { events, more } = dayEvents(
          key,
          zone,
          now,
          tasks,
          query.data?.items ?? [],
          key === selected ? limit : key === tomorrow ? 10 : 3,
        );
        const starts = new Map<number, number>();
        for (const event of events)
          if (!event.recorded) starts.set(slot(event), (starts.get(slot(event)) ?? 0) + 1);
        const visible = events.filter((event) => event.name.toLowerCase().includes(search));
        return [key, { visible, starts, more }] as const;
      }),
    );
  }, [days, tomorrow, selected, limit, zone, now, tasks, query.data, search]);
  const { visible, starts, more } = calendar.get(selected)!;
  const conflicts = visible.filter(
    (event) => !event.recorded && (starts.get(slot(event)) ?? 0) > 1,
  );
  const time = new Intl.DateTimeFormat(undefined, {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
  });
  const future = draftTime(selected, now, zone);
  const choose = (value: string) => {
    if (!validDay(value)) return "Choose a date in YYYY-MM-DD format.";
    setPicked(value === today ? null : value);
    setLimit(12);
    return dayLabel(value);
  };
  const move = (delta: number) =>
    choose(weekly ? shift(selected, delta * 7) : shift(selected, 0, delta));
  const open = (event: CalendarEvent) => {
    if (event.source === "Workflow") workflow(event.id);
    else select(event.id);
    return event.name;
  };
  const add = () => {
    const start = draftTime(selected, Date.now(), zone);
    if (!start || !create) return "Choose an available future time.";
    create(selected, start);
    return "New schedule for " + dayLabel(selected);
  };
  const unavailable = failed || query.status === "error";
  const loading = pending || query.status === "loading";
  const empty = unavailable
    ? "Some timing information is unavailable."
    : loading
      ? "Loading schedules…"
      : search
        ? "No matching runs."
        : selected < today
          ? "No recorded runs for this day."
          : "Nothing scheduled for this day.";
  const describe = (events: readonly CalendarEvent[], withDates = false) => {
    const spoken = events
      .slice(0, 10)
      .map((e) => {
        const date = withDates ? dayLabel(dateKey(e.at, zone)) + " " : "";
        return date + time.format(e.at) + " " + e.name + ", " + outcome(e);
      })
      .join(". ");
    if (!spoken && withDates && !loading && !unavailable) return "No upcoming runs in this period.";
    return spoken || empty;
  };
  useVoiceTarget(JSON.stringify([selected, visible.map((e) => [e.id, e.at])]));
  useVoiceActions([
    { phrases: ["show today's calendar", "go to today"], run: () => choose(today) },
    { phrases: ["select date"], prefix: "select date", run: choose },
    {
      phrases: ["show weekly calendar"],
      run: () => {
        setWeekly(true);
        return "Week of " + dayLabel(selected);
      },
    },
    {
      phrases: ["show monthly calendar"],
      run: () => {
        setWeekly(false);
        return dayLabel(selected);
      },
    },
    { phrases: ["previous calendar period"], run: () => move(-1) },
    { phrases: ["next calendar period"], run: () => move(1) },
    ...[-1, 1].flatMap((d) =>
      ["month", "year"].map((unit) => ({
        phrases: [(d === 1 ? "next " : "previous ") + unit],
        run: () => choose(shift(selected, 0, d * (unit === "year" ? 12 : 1))),
      })),
    ),
    {
      phrases: ["read selected day", "read agenda"],
      run: () => dayLabel(selected) + ". " + describe(visible),
    },
    {
      phrases: ["read upcoming runs"],
      run: () =>
        describe(
          days.flatMap((d) => calendar.get(d)!.visible.filter((e) => !e.recorded)),
          true,
        ),
    },
    {
      phrases: ["read schedule conflicts", "read overlapping runs"],
      run: () =>
        conflicts.length ? describe(conflicts) : "No simultaneous starts in this day's preview.",
    },
    {
      phrases: ["what runs tomorrow"],
      run: () => {
        choose(tomorrow);
        return describe(calendar.get(tomorrow)!.visible, true);
      },
    },
    ...(future && create
      ? [{ phrases: ["schedule this day", "schedule selected day"], run: add }]
      : []),
    ...(more
      ? [
          {
            phrases: ["show more times"],
            run: () => {
              setLimit((n) => n + 24);
              return "Showing more times.";
            },
          },
        ]
      : []),
    ...visible.map((event, index) => ({
      phrases: ["open calendar event " + (index + 1)],
      run: () => open(event),
    })),
  ]);

  const month = civil(selected).toLocaleDateString(undefined, {
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  });
  return (
    <section
      aria-label="Schedule calendar"
      data-liquid-panel=""
      className={macDesktop ? "@container rounded-(--surface-radius) border bg-card text-sm" : "@container rounded-(--surface-radius) border bg-card text-xs"}
    >
      <header className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <div className="mr-auto flex items-center">
          <button
            className={nav}
            aria-label="Previous year"
            title="Previous year"
            onClick={() => choose(shift(selected, 0, -12))}
          >
            <ChevronsLeft />
          </button>
          <button
            className={nav}
            aria-label={weekly ? "Previous week" : "Previous month"}
            onClick={() => move(-1)}
          >
            <ChevronLeft />
          </button>
          <h3 className="w-32 text-center text-sm font-semibold" aria-live="polite">
            {month}
          </h3>
          <button
            className={nav}
            aria-label={weekly ? "Next week" : "Next month"}
            onClick={() => move(1)}
          >
            <ChevronRight />
          </button>
          <button
            className={nav}
            aria-label="Next year"
            title="Next year"
            onClick={() => choose(shift(selected, 0, 12))}
          >
            <ChevronsRight />
          </button>
        </div>
        <Button size="orbit" variant="outline" onClick={() => choose(today)}>
          Today
        </Button>
        <input
          type="date"
          aria-label="Jump to date"
          min="1000-01-01"
          max="9999-12-31"
          className="h-8 rounded-lg border bg-transparent px-2"
          value={selected}
          onChange={(e) => choose(e.target.value)}
        />
        <select
          aria-label="Calendar range"
          className="h-8 rounded-lg border bg-transparent px-2"
          value={weekly ? "week" : "month"}
          onChange={(e) => setWeekly(e.target.value === "week")}
        >
          <option value="month">Month</option>
          <option value="week">Week</option>
        </select>
      </header>
      <div className="grid @min-[670px]:grid-cols-[minmax(0,1.65fr)_minmax(255px,1fr)]">
        <div className="grid grid-cols-7 content-start gap-1 p-3 text-center tabular-nums">
          {DAY_NAMES.map((day) => (
            <span key={day} className="py-1 text-muted-foreground">
              {day}
            </span>
          ))}
          {days.map((day) => {
            const events = calendar.get(day)!.visible;
            const active = selected === day;
            const outside = !weekly && day.slice(0, 7) !== selected.slice(0, 7);
            return (
              <button
                key={day}
                disabled={!validDay(day)}
                aria-label={dayLabel(day) + (events.length ? ", has runs" : "")}
                aria-current={day === today ? "date" : undefined}
                aria-pressed={active}
                onClick={() => choose(day)}
                className={cn(
                  "flex h-12 flex-col items-center justify-center gap-1 rounded-lg transition-colors focus-visible:ring-2",
                  outside && "text-muted-foreground/60",
                  !active && "hover:bg-muted",
                  active
                    ? "bg-primary font-semibold text-primary-foreground"
                    : today === day
                      ? "bg-primary/10 font-semibold text-primary ring-1 ring-inset ring-primary/50"
                      : "bg-foreground/[0.025]",
                )}
              >
                {Number(day.slice(-2))}
                <span className="flex h-1.5 gap-1" aria-hidden>
                  {events.slice(0, 3).map((e, i) => (
                    <span
                      key={i}
                      className={cn(
                        macDesktop ? "size-2" : "size-1.5 rounded-full",
                        macDesktop && (e.recorded==="failed" ? "rotate-45 rounded-[1px]" : e.recorded ? "rounded-full" : "rounded-full ring-1 ring-current bg-transparent!"),
                        active
                          ? "bg-current"
                          : e.recorded === "failed"
                            ? "bg-[var(--orbit-danger)]"
                            : e.recorded
                              ? "bg-muted-foreground"
                              : "bg-primary",
                      )}
                    />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
        <section
          aria-label="Selected day"
          className="flex min-w-0 flex-col gap-3 border-t bg-muted/20 p-4 @min-[670px]:border-t-0 @min-[670px]:border-l"
        >
          <h4 className="font-semibold" aria-live="polite">
            {dayLabel(selected)}
          </h4>
          {visible.length ? (
            <ol className="max-h-60 space-y-1 overflow-y-auto">
              {visible.map((event, i) => (
                <li key={event.id + ":" + i}>
                  <button
                    className="flex w-full items-baseline gap-2 rounded-lg bg-card/80 p-2 text-left hover:bg-muted"
                    onClick={() => open(event)}
                  >
                    <time className="shrink-0 font-medium tabular-nums">
                      {time.format(event.at)}
                    </time>
                    <span className="min-w-0 break-words">
                      {event.name}
                      <span
                        className={cn(
                          "mt-1 block text-muted-foreground",
                          event.recorded === "failed" && "text-[var(--orbit-danger)]",
                        )}
                      >
                        {event.source} · {outcome(event)}
                        {conflicts.includes(event) && " · Same minute"}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-muted-foreground" role="status">
              {empty}
            </p>
          )}
          {more && visible.length > 0 && (
            <button className="self-start underline" onClick={() => setLimit((n) => n + 24)}>
              Show more times
            </button>
          )}
          {future && (
            <Button
              size="orbit"
              variant="outline"
              className="mt-auto w-full"
              disabled={!create}
              onClick={add}
            >
              <Plus aria-hidden />
              Schedule for{" "}
              {civil(selected).toLocaleDateString(undefined, {
                timeZone: "UTC",
                month: "short",
                day: "numeric",
              })}
            </Button>
          )}
        </section>
      </div>
      <footer className="flex flex-wrap gap-x-4 gap-y-1 border-t px-4 py-2.5 text-muted-foreground">
        <span>
          <span className="text-primary">{macDesktop ? "○" : "●"}</span> Upcoming
        </span>
        <span>● Recorded</span>
        <span>
          <span className="text-[var(--orbit-danger)]">{macDesktop?"◆":"●"}</span> Failed
        </span>
        <span>{zone} · Standalone schedules retain only their latest run.</span>
        {unavailable && <span role="alert">Some scheduled runs could not be loaded.</span>}
      </footer>
    </section>
  );
}
