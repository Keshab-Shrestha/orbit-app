import { useEffect, useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import { SelectBox, TextInput } from "../ui/fields";
import {
  DAY_NAMES,
  defaultSchedule,
  parseSchedule,
  previewSchedule,
  serializeSchedule,
  systemTimeZone,
  type Freq,
  type ScheduleState,
} from "./schedule";

const FREQS: ReadonlyArray<{ readonly id: Freq; readonly label: string }> = [
  { id: "minutes", label: "Every N minutes" },
  { id: "hours", label: "Every N hours" },
  { id: "daily", label: "Daily" },
  { id: "weekdays", label: "Weekdays" },
  { id: "weekly", label: "Weekly" },
  { id: "monthly", label: "Monthly" },
  { id: "once", label: "Once" },
];

const caption = "text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]";

function zones(current: string): string[] {
  const all = (Intl as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  return [...new Set([systemTimeZone(), current, ...all])];
}

export interface SchedulePickerProps {
  /** The stored schedule text. */
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly invalid?: boolean;
  /** Tests set a fixed clock. */
  readonly now?: Date;
}

/** Structured schedule input. It reads and writes the same text the old text field did. */
export function SchedulePicker({ value, onChange, invalid, now }: SchedulePickerProps) {
  const [state, setState] = useState<ScheduleState>(() => parseSchedule(value));
  const [advancedOpen, setAdvancedOpen] = useState(() => state.advanced !== null);
  const set = (next: Partial<ScheduleState>) => {
    const merged = { ...state, ...next };
    setState(merged);
    onChange(serializeSchedule(merged));
  };
  // An empty stored value shows the default picker, so it must store that default too.
  const [seeded, setSeeded] = useState(false); // once only: `seeded` stops a later change of `value` or `state` from calling `onChange` again
  useEffect(() => {
    if (seeded) return;
    setSeeded(true);
    if (value.trim() === "") onChange(serializeSchedule(state));
  }, [seeded, value, state, onChange]);
  const preview = useMemo(() => previewSchedule(state, now ?? new Date()), [state, now]);
  const zoneList = useMemo(() => zones(state.tz), [state.tz]);
  const picking = state.advanced === null;
  const needsTime = picking && state.freq !== "minutes" && state.freq !== "hours";

  return (
    <div className="flex flex-col gap-2.5" data-testid="schedule-picker">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="sched-freq" className={caption}>
          Repeats
        </label>
        <SelectBox
          id="sched-freq"
          value={state.freq}
          disabled={!picking}
          onChange={(event) => set({ freq: event.target.value as Freq })}
        >
          {FREQS.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </SelectBox>
      </div>

      {picking && (state.freq === "minutes" || state.freq === "hours") ? (
        <div className="flex items-center gap-2">
          <label htmlFor="sched-every" className={caption}>
            Every
          </label>
          <TextInput
            id="sched-every"
            type="number"
            min={1}
            max={state.freq === "minutes" ? 59 : 23}
            className="w-20"
            value={state.every}
            onChange={(event) => set({ every: Number(event.target.value) || 1 })}
          />
          <span className={caption}>{state.freq === "minutes" ? "minutes" : "hours"}</span>
        </div>
      ) : null}

      {picking && state.freq === "weekly" ? (
        <div role="group" aria-label="Days of the week" className="flex flex-wrap gap-1.5">
          {DAY_NAMES.map((name, day) => {
            const on = state.days.includes(day);
            return (
              <button
                key={name}
                type="button"
                aria-pressed={on}
                onClick={() => set({ days: on ? state.days.filter((d) => d !== day) : [...state.days, day] })}
                className={cn(
                  "inline-flex h-7 min-w-9 cursor-pointer items-center justify-center rounded-full border px-2 text-[length:var(--orbit-text-caption)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)]",
                  on
                    ? "border-[var(--orbit-fg-2)] bg-[var(--orbit-surface-3)] text-[var(--orbit-fg)]"
                    : "border-[var(--orbit-border)] text-[var(--orbit-fg-2)] hover:border-[var(--orbit-border-hover)]",
                )}
              >
                {name}
              </button>
            );
          })}
        </div>
      ) : null}

      {picking && state.freq === "monthly" ? (
        <div className="flex items-center gap-2">
          <label htmlFor="sched-dom" className={caption}>
            Day of month
          </label>
          <TextInput
            id="sched-dom"
            type="number"
            min={1}
            max={31}
            className="w-20"
            value={state.dayOfMonth}
            onChange={(event) => set({ dayOfMonth: Number(event.target.value) || 1 })}
          />
        </div>
      ) : null}

      {picking && state.freq === "once" ? (
        <div className="flex items-center gap-2">
          <label htmlFor="sched-date" className={caption}>
            Date
          </label>
          <TextInput
            id="sched-date"
            type="date"
            className="w-auto"
            value={state.date}
            aria-invalid={invalid && state.date === ""}
            onChange={(event) => set({ date: event.target.value })}
          />
        </div>
      ) : null}

      {needsTime ? (
        <div className="flex items-center gap-2">
          <label htmlFor="sched-time" className={caption}>
            Time
          </label>
          <TextInput
            id="sched-time"
            type="time"
            className="w-auto"
            value={state.time}
            onChange={(event) => event.target.value && set({ time: event.target.value })}
          />
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        <label htmlFor="sched-tz" className={caption}>
          Time zone
        </label>
        <SelectBox
          id="sched-tz"
          className="min-w-0 flex-1"
          value={state.tz}
          disabled={!picking}
          onChange={(event) => set({ tz: event.target.value })}
        >
          {zoneList.map((zone) => (
            <option key={zone} value={zone}>
              {zone}
            </option>
          ))}
        </SelectBox>
      </div>

      <p aria-live="polite" data-testid="schedule-preview" className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg)]">
        {preview.text === "" ? "Choose when it runs." : preview.text}
        {preview.next ? <span className={cn(caption, "block")}>Would run next: {preview.next}</span> : null}
        {preview.error ? <span className="block text-[length:var(--orbit-text-caption)] text-[var(--orbit-danger)]">{preview.error}</span> : null}
      </p>

      <details open={advancedOpen} onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}>
        <summary className={cn(caption, "cursor-pointer")}>Advanced: cron</summary>
        <div className="mt-1.5 flex flex-col gap-1.5">
          <TextInput
            aria-label="Cron or custom schedule text"
            className="font-[family-name:var(--orbit-font-mono)]"
            placeholder="0 8 * * 1-5"
            value={state.advanced ?? ""}
            aria-invalid={invalid ? true : undefined}
            onChange={(event) => {
              const text = event.target.value;
              if (text.trim() === "") {
                const reset = { ...defaultSchedule(state.tz), tz: state.tz };
                setState(reset);
                onChange(serializeSchedule(reset));
                return;
              }
              // Text that matches a picker shape switches back to the picker; keep it raw while typing.
              setState({ ...state, advanced: text });
              onChange(text.trim());
            }}
          />
          <p className={caption}>Five fields: minute hour day month weekday. Clear the field to use the picker.</p>
        </div>
      </details>
    </div>
  );
}
