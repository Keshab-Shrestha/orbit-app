import { useEffect, useState } from "react";
import { CalendarDays } from "lucide-react";
import * as Schema from "effect/Schema";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@orbit/contracts";
import { useEnvironmentScope } from "../../state/session";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { Popover, PopoverTrigger, PopoverPopup } from "../ui/popover";

type Calendar = {
  login: string;
  totalContributions: number;
  weeks: { contributionDays: { date: string; weekday: number; contributionCount: number }[] }[];
};
export function GitHubCalendar({ control = false }: { control?: boolean }) {
  const env = usePrimaryEnvironmentId();
  const operate = useEnvironmentScope(env, AuthOrchestrationOperateScope);
  const settings = useEnvironmentScope(env, AuthSettingsWriteScope);
  const [on, toggle] = useLocalStorage("orbit:github-year:" + env, false, Schema.Boolean);
  const [data, setData] = useState<Calendar | null>(null);
  const [failed, fail] = useState(false);
  const [retry, refresh] = useState(0);
  const active = !!(env && operate && settings);
  useEffect(() => {
    setData(null);
    fail(false);
    if (!active || control || !on) return;
    const abort = new AbortController();
    const load = async () => {
      try {
        const res = await fetch("/api/rag/github-calendar", {
          method: "POST",
          cache: "no-store",
          redirect: "error",
          signal: abort.signal,
        });
        if (!res.ok) {
          if (!abort.signal.aborted) {fail(true);setData(null);}
          return;
        }
        const value: Calendar = await res.json();
        if (!abort.signal.aborted) {
          setData(value);
          fail(false);
        }
      } catch {
        if (!abort.signal.aborted) {
          fail(true);
          setData(null);
        }
      }
    };
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 3600000);
    return () => {
      abort.abort();
      clearInterval(timer);
    };
  }, [active, control, on, retry, env]);
  if (!active) return null;
  if (control)
    return (
      <Popover>
        <PopoverTrigger aria-label="GitHub calendar" title="GitHub calendar">
          <CalendarDays className="size-3.5" />
        </PopoverTrigger>
        <PopoverPopup side="bottom" className="max-w-64 p-3 text-xs">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={on} onChange={(e) => toggle(e.target.checked)} />
            Show GitHub contributions
          </label>
          <p className="mt-2 text-muted-foreground">
            Reads your last year of activity on GitHub.com using the GitHub CLI account signed in on
            this Mac.
          </p>
        </PopoverPopup>
      </Popover>
    );
  if (!on) return null;
  return (
    <section
      className="mt-auto px-2 py-3 text-xs text-muted-foreground"
      aria-label="GitHub contributions"
    >
      {failed ? (
        <button type="button" onClick={() => refresh((n) => n + 1)}>
          Check GitHub CLI sign-in · Retry
        </button>
      ) : !data ? (
        "Loading GitHub…"
      ) : (
        <>
          <div className="mb-1 flex items-center justify-between">
            <span className="truncate">{data.login}</span>
            <span>{data.totalContributions.toLocaleString()} in 12 months</span>
          </div>
          <div
            className="grid gap-px"
            style={{ gridTemplateColumns: "repeat(" + data.weeks.length + ",1fr)" }}
          >
            {data.weeks.map((week, i) => (
              <div className="grid grid-rows-7 gap-px" key={i}>
                {week.contributionDays.map((day) => (
                  <span
                    key={day.date}
                    title={day.date + " · " + day.contributionCount + " contributions"}
                    style={{
                      gridRow: day.weekday + 1,
                      aspectRatio: "1",
                      background: "var(--orbit-chat-gold)",
                      opacity: day.contributionCount
                        ? Math.min(1, 0.32 + Math.log2(day.contributionCount) * 0.16)
                        : 0.09,
                    }}
                  />
                ))}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
