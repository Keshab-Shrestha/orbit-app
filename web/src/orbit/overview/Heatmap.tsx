import { useCallback, useState } from "react";

import { observeResize } from "../../lib/observeResize";
import { heatLevel } from "./chartMath";

const INTENSITY = [0, 0.24, 0.44, 0.68, 0.95] as const;
const DAY_MS = 86_400_000;
const WEEK_COLUMN_WIDTH = 20;
const WEEKDAY_LABEL_WIDTH = 36;
const YEAR_DAYS = 365;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const month = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" });
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeZone: "UTC" });

function cellColor(intensity: number) {
  return `color-mix(in srgb, var(--orb-ice, var(--orbit-success)) ${intensity * 100}%, var(--orbit-inset-bg))`;
}

/** A commit calendar with one column per week and an aligned row for each weekday. */
export function Heatmap({
  counts,
  lastDay,
}: {
  readonly counts: ReadonlyArray<number>;
  /** Calendar day of the last cell, YYYY-MM-DD. */
  readonly lastDay: string;
}) {
  const [weekCapacity, setWeekCapacity] = useState(Infinity);
  const measure = useCallback((root: HTMLDivElement) => {
    const update = () => {
      const width = root.clientWidth;
      if (width > 0) setWeekCapacity(Math.max(1, Math.floor((width - WEEKDAY_LABEL_WIDTH) / WEEK_COLUMN_WIDTH)));
    };
    update();
    return observeResize(root, update);
  }, []);
  if (counts.length === 0) return null;
  const end = Date.parse(`${lastDay}T00:00:00Z`);
  const lastWeekDays = (new Date(end).getUTCDay() + 6) % 7 + 1;
  const visible = counts.slice(-((weekCapacity - 1) * 7 + lastWeekDays));
  const start = end - (visible.length - 1) * DAY_MS;
  const leading = (new Date(start).getUTCDay() + 6) % 7;
  const weeks = Math.ceil((leading + visible.length) / 7);
  const max = Math.max(...counts);
  const total = visible.reduce((sum, count) => sum + count, 0);
  const days = visible.map((count, index) => ({
    count,
    date: new Date(start + index * DAY_MS),
    column: Math.floor((leading + index) / 7) + 1,
    row: (leading + index) % 7 + 1,
  }));
  const months = new Map(days
    .filter(({ date }, index) => index === 0 || date.getUTCDate() === 1)
    .map(({ date, column }) => [column, month.format(date)]));
  // At a cropped edge, leave room for a full month name before the next label.
  const labels = Array.from(months).filter(([column], index, entries) => {
    const next = entries[index + 1];
    return (!next || next[0] - column >= 3) && (weeks < 3 || weeks - column >= 1);
  });
  const columns = { gridTemplateColumns: `repeat(${weeks}, minmax(0, 1fr))` };

  return (
    <div ref={measure} data-testid="heatmap" className="min-w-0 space-y-2">
      <p className="text-[length:var(--orbit-text-caption)] tabular-nums text-[var(--orbit-fg-2)]">
        {total.toLocaleString()} {total === 1 ? "commit" : "commits"} in the last {visible.length} days
      </p>
      <div className="grid w-full grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1"
        style={counts.length < YEAR_DAYS ? { maxWidth: `${weeks * 1.65 + 2.25}rem` } : undefined}>
        <div aria-hidden="true" className="col-start-2 grid gap-1 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]" style={columns}>
          {labels.map(([column, label]) => (
            <span key={column} className="whitespace-nowrap" style={{ gridColumn: column, gridRow: 1 }}>{label}</span>
          ))}
        </div>
        <div aria-hidden="true" className="row-start-2 grid grid-rows-7 items-center gap-1 leading-3 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
          {WEEKDAYS.map((label, index) => (
            <span key={label} style={{ gridRow: index + 1 }} className={index % 2 === 0 && index < 6 ? "" : "invisible"}>{label}</span>
          ))}
        </div>
        <ol
          role="list"
          aria-label={`Commits in the last ${visible.length} days, ${total} in total`}
          className="col-start-2 row-start-2 m-0 grid list-none grid-rows-7 gap-1 p-0"
          style={columns}
        >
          {days.map(({ date, count, column, row }) => {
            const label = `${fullDate.format(date)}: ${count} ${count === 1 ? "commit" : "commits"}`;
            const level = heatLevel(count, max);
            return (
              <li
                key={date.getTime()}
                aria-label={label}
                title={label}
                data-level={level}
                className="h-[clamp(16px,1.35vw,24px)] w-full self-center rounded-[4px] border border-[var(--orbit-border-subtle)] hover:border-[var(--orbit-fg-2)]"
                style={{ gridColumn: column, gridRow: row, backgroundColor: cellColor(INTENSITY[level]) }}
              />
            );
          })}
        </ol>
      </div>
      <div aria-hidden="true" className="flex items-center gap-1.5 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
        <span>Less</span>
        {INTENSITY.map((intensity) => (
          <span key={intensity} className="size-2.5 rounded-[2px] border border-[var(--orbit-border-subtle)]" style={{ backgroundColor: cellColor(intensity) }} />
        ))}
        <span>More</span>
      </div>
    </div>
  );
}
