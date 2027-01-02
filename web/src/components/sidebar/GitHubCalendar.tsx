import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@orbit/contracts";
import { CalendarDays } from "lucide-react";
import { useEffect, useState } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

interface Day { readonly date: string; readonly weekday: number; readonly contributionCount: number }
interface Calendar {
  readonly login: string;
  readonly totalContributions: number;
  readonly weeks: ReadonlyArray<{ readonly contributionDays: ReadonlyArray<Day> }>;
}
type Shown = { readonly state: "loading" | "failed" } | { readonly state: "ready"; readonly calendar: Calendar };

const STRENGTH = [8, 32, 52, 74, 100] as const;
const monthName = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" });
const dayName = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const color = (strength: number) => `color-mix(in srgb, var(--orbit-success) ${strength}%, var(--muted))`;
const level = (count: number, max: number) => (count === 0 ? 0 : Math.min(4, Math.ceil((count / max) * 4)));

/** The first week of each month carries its name. A name that would touch the next one stays out. */
function monthLabels(weeks: Calendar["weeks"]) {
  const starts = weeks.flatMap((week, index) => {
    const first = week.contributionDays[0];
    if (!first) return [];
    const before = weeks[index - 1]?.contributionDays[0];
    return before?.date.slice(0, 7) === first.date.slice(0, 7) ? [] : [{ index, name: monthName.format(new Date(first.date)) }];
  });
  return starts.filter((start, at) => (starts[at + 1]?.index ?? weeks.length) - start.index >= 3);
}

function Year({ calendar }: { readonly calendar: Calendar }) {
  const days = calendar.weeks.flatMap((week) => week.contributionDays);
  const max = Math.max(1, ...days.map((day) => day.contributionCount));
  const columns = { gridTemplateColumns: `repeat(${calendar.weeks.length}, 9px)` };
  return (
    <>
      <div className="flex items-baseline justify-between gap-6">
        <b className="text-sm font-semibold">{calendar.totalContributions.toLocaleString()} contributions in 12 months</b>
        <span className="truncate text-xs text-muted-foreground">{calendar.login}</span>
      </div>
      {/* On a phone the newest weeks show first. */}
      <div className="mt-3 flex flex-row-reverse overflow-x-auto pb-1">
        <div className="mr-auto shrink-0">
          <div aria-hidden className="grid h-4 gap-0.5 text-2xs text-muted-foreground" style={columns}>
            {monthLabels(calendar.weeks).map((month) => <span key={month.index} className="whitespace-nowrap" style={{ gridColumn: month.index + 1, gridRow: 1 }}>{month.name}</span>)}
          </div>
          <div role="img" aria-label={`${calendar.totalContributions} contributions on GitHub in the last 12 months`} className="grid grid-rows-[repeat(7,9px)] gap-0.5" style={columns}>
            {calendar.weeks.flatMap((week, index) => week.contributionDays.map((day) => (
              <span key={day.date} className="rounded-[2px]" title={`${dayName.format(new Date(day.date))}: ${day.contributionCount}`}
                style={{ gridColumn: index + 1, gridRow: day.weekday + 1, background: color(STRENGTH[level(day.contributionCount, max)]!) }} />
            )))}
          </div>
        </div>
      </div>
      <div aria-hidden className="mt-2 flex items-center justify-end gap-1 text-2xs text-muted-foreground">
        Less{STRENGTH.map((strength) => <span key={strength} className="size-[9px] rounded-[2px]" style={{ background: color(strength) }} />)}More
      </div>
    </>
  );
}

/** One button. It opens the last 12 months of the owner on GitHub, read with the GitHub CLI sign-in. Nothing loads before the click. */
export function GitHubCalendar() {
  const env = usePrimaryEnvironmentId();
  const operate = useEnvironmentScope(env, AuthOrchestrationOperateScope);
  const settings = useEnvironmentScope(env, AuthSettingsWriteScope);
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [shown, setShown] = useState<Shown>({ state: "loading" });
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    // The last answer stays in view while a new one loads.
    setShown((last) => (last.state === "ready" ? last : { state: "loading" }));
    fetch("/api/rag/github-calendar", { method: "POST", cache: "no-store", redirect: "error", signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`GitHub calendar: ${response.status}`);
        setShown({ state: "ready", calendar: (await response.json()) as Calendar });
      })
      .catch(() => { if (!abort.signal.aborted) setShown({ state: "failed" }); });
    return () => abort.abort();
  }, [open, attempt, env]);
  if (!env || !operate || !settings) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<button type="button" aria-label="GitHub calendar" title="Your year on GitHub" />}>
        <CalendarDays className="size-3.5" />
      </PopoverTrigger>
      <PopoverPopup align="start" className="max-w-[calc(100vw-1.5rem)]">
        <div aria-live="polite" className="min-h-32 w-[581px] max-w-full">
          {shown.state === "ready" ? <Year calendar={shown.calendar} />
            : shown.state === "loading" ? <p className="text-sm text-muted-foreground">Loading your year from GitHub…</p>
            : <div className="grid justify-items-start gap-3 text-sm">
                <p>GitHub did not answer. Check that the GitHub CLI is signed in: run <code>gh auth status</code> in a terminal.</p>
                <Button size="sm" variant="outline" onClick={() => setAttempt((count) => count + 1)}>Try again</Button>
              </div>}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
