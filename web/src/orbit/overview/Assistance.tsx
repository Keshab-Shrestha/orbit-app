import { WatchPanel } from "./WatchPanel";
import type { BriefingTopic } from "@orbit/contracts";
import { useProjects } from "../../state/entities";
import { useEffect, useState, useSyncExternalStore } from "react";
import { macDesktop } from "../../lib/macDefaults";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useVoiceActions } from "../voice/voiceActions";

type Kind = BriefingTopic | "Assignment" | "Approval" | "Worker" | "Review" | "Research";
type Event = { topic?: Kind; at: number; verb: "Opened" | "Dismissed" | "Snoozed" | "Muted" };
export type PlanChoice = "Pinned" | "Earlier" | "Later" | "Tomorrow";
export type Preferences = {
  monitor?: boolean;
  evening?: string;
  reviewed?: string;
  learnHours?: boolean;
  hours?: Record<string, number[]>;
  plan?: Record<string, { choice: PlanChoice; at: number }>;
  lastPlan?: { at: number; rows: Record<string, { done: number; decision: boolean }> };
  daily?: string;
  delivered?: string;
  related?: boolean;
  focus?: string;
  off?: boolean;
  quiet?: boolean;
  until?: Record<string, number>;
  muted?: Kind[];
  events?: Event[];
};
const change = "orbit.assistance.changed";
function subscribe(fn: () => void) {
  window.addEventListener(change, fn);
  window.addEventListener("storage", fn);
  return () => {
    window.removeEventListener(change, fn);
    window.removeEventListener("storage", fn);
  };
}
function parse(raw: string | null): Preferences {
  try {
    return JSON.parse(raw ?? "{}") ?? {};
  } catch {
    return {};
  }
}
export function useAssistance() {
  const env = usePrimaryEnvironmentId();
  const key = "orbit.assistance.v1." + env;
  const raw = useSyncExternalStore(
    subscribe,
    () => (macDesktop && env ? localStorage.getItem(key) : null),
    () => null,
  );
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!macDesktop) return;
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 60000);
    window.addEventListener("focus", tick);
    return () => {
      window.removeEventListener("focus", tick);
      window.clearInterval(timer);
    };
  }, []);
  const prefs = parse(raw);
  const hour = new Date(now).getHours();
  const quiet = prefs.quiet && (hour >= 22 || hour < 8);
  const allowed = (id: string, topic: Kind) =>
    macDesktop &&
    !!env &&
    !prefs.off &&
    !quiet &&
    !prefs.muted?.includes(topic) &&
    !(Number(prefs.until?.[id]) > now);
  function update(fn: (prev: Preferences) => Preferences) {
    if (!env) return "No active environment";
    try {
      localStorage.setItem(key, JSON.stringify(fn(parse(localStorage.getItem(key)))));
      window.dispatchEvent(new Event(change));
      setError("");
      return "Saved";
    } catch {
      setError("Could not save assistance preferences");
      return "Could not save preferences";
    }
  }
  function record(id: string, topic: Kind, verb: Event["verb"]) {
    const at = Date.now();
    return update((prev) => {
      const until = Object.fromEntries(Object.entries(prev.until ?? {}).filter(([, t]) => t > at));
      if (verb === "Snoozed") until[id] = at + 3600000;
      if (verb === "Dismissed") until[id] = at + 30 * 86400000;
      if (verb === "Opened" && topic !== "Plan" && topic !== "Deadline") until[id] = at + 86400000;
      return {
        ...prev,
        until,
        ...(verb === "Muted" ? { muted: [...new Set([...(prev.muted ?? []), topic])] } : {}),
        events: [
          ...(prev.events ?? []).filter((e) => e.at > at - 7 * 86400000),
          { at, verb, topic },
        ].slice(-250),
      };
    });
  }
  function prioritize(id: string, choice?: PlanChoice) {
    const at = Date.now();
    return update((prev) => {
      const plan = Object.fromEntries(
        Object.entries(prev.plan ?? {})
          .filter(([, v]) => at - v.at < 30 * 86400000)
          .sort(([, a], [, b]) => b.at - a.at)
          .slice(0, 249),
      );
      if (choice) plan[id] = { choice, at };
      else delete plan[id];
      return { ...prev, plan };
    });
  }
  return { env, now, prefs, allowed, record, update, quiet, error, prioritize };
}
type Controls = ReturnType<typeof useAssistance>;
export function SuggestionControls({
  state,
  id,
  topic,
  why,
  number,
  follow,
  feedback,
}: {
  feedback?: ((action: "dismiss" | "snooze") => void) | undefined;
  number?: number;
  state: Controls;
  id: string;
  topic: Kind;
  why: string;
  follow: () => void | Promise<unknown>;
}) {
  const [show, setShow] = useState(false);
  const actions = [
    {
      name: "Why this?",
      phrase: "why this suggestion",
      run: () => {
        setShow(true);
        return why;
      },
    },
    {
      name: "Open source",
      phrase: "open suggestion source",
      run: async () => {
        const result = await follow();
        if (typeof result === "string") return result;
        return "Opened source.";
      },
    },
    {
      name: "Snooze 1h",
      phrase: "snooze suggestion",
      run: () => {
        feedback?.("snooze");
        return state.record(id, topic, "Snoozed");
      },
    },
    {
      name: "Dismiss 30d",
      phrase: "dismiss suggestion",
      run: () => {
        feedback?.("dismiss");
        return state.record(id, topic, "Dismissed");
      },
    },
    {
      name: "Mute " + topic.toLowerCase(),
      phrase: "mute this topic",
      run: () => state.record(id, topic, "Muted"),
    },
  ];
  useVoiceActions(
    actions.map((a) => ({ phrases: [number ? a.phrase + " " + number : a.phrase], run: a.run })),
  );
  return (
    <div className="flex w-full flex-wrap items-center gap-3 text-xs">
      <button
        className="rounded-lg bg-primary px-3 py-1.5 font-medium text-primary-foreground"
        type="button"
        onClick={() => void follow()}
      >
        {topic === "Worker" || topic === "Research" ? "Open source" : "Review"}
      </button>
      <button
        className="hover:underline"
        aria-expanded={show}
        type="button"
        onClick={() => setShow(!show)}
      >
        Why this?
      </button>
      <details className="self-center">
        <summary className="cursor-pointer">More</summary>
        <div className="flex flex-wrap gap-3 py-2">
          {actions.slice(2).map((a) => (
            <button
              type="button"
              key={a.name}
              className="hover:underline"
              onClick={() => void a.run()}
            >
              {a.name}
            </button>
          ))}
        </div>
      </details>
      {show && <p className="w-full">{why}</p>}
      {state.error && <p role="alert">{state.error}</p>}
    </div>
  );
}
export function AssistancePreferences({ state }: { state: Controls }) {
  const { prefs, update } = state;
  const projects = useProjects().filter((p) => p.environmentId === state.env);
  const events = (prefs.events ?? []).filter((e) => e.at > Date.now() - 7 * 86400000);
  const report = ["Opened", "Dismissed", "Snoozed", "Muted"]
    .map((verb) => verb + " " + events.filter((e) => e.verb === verb).length)
    .join(" · ");
  const reset = () =>
    update((p) => ({
      ...p,
      muted: [],
      until: {},
      events: [],
      plan: {},
      hours: {},
      lastPlan: { at: 0, rows: {} },
    }));
  useVoiceActions([
    { phrases: ["read suggestion history"], run: () => report },
    { phrases: ["pause suggestions"], run: () => update((p) => ({ ...p, off: true })) },
    { phrases: ["resume suggestions"], run: () => update((p) => ({ ...p, off: false })) },
    { phrases: ["enable quiet hours"], run: () => update((p) => ({ ...p, quiet: true })) },
    { phrases: ["disable quiet hours"], run: () => update((p) => ({ ...p, quiet: false })) },
  ]);
  return (
    <details className="text-xs text-muted-foreground">
      <summary>Suggestions · {prefs.off ? "Paused" : state.quiet ? "Quiet hours" : "On"}</summary>
      <div className="mt-2 grid gap-2">
        <label>
          <input
            type="checkbox"
            checked={!prefs.off}
            onChange={() => update((p) => ({ ...p, off: !p.off }))}
          />{" "}
          Show suggestions in Briefing and team chats
        </label>
        <label>
          <input
            type="checkbox"
            checked={!!prefs.quiet}
            onChange={() => update((p) => ({ ...p, quiet: !p.quiet }))}
          />{" "}
          Quiet hours · 10 pm – 8 am
        </label>
        <label>
          <input
            type="checkbox"
            checked={!!prefs.daily}
            onChange={() => update((p) => ({ ...p, daily: p.daily ? "" : "09:00" }))}
          />{" "}
          Daily briefing reminder
        </label>
        {prefs.daily && (
          <label>
            <input
              type="time"
              aria-label="Daily reminder time"
              className="rounded border bg-background p-1 text-foreground"
              value={prefs.daily}
              onChange={(e) => {
                const daily = e.currentTarget.value;
                if (daily) update((p) => ({ ...p, daily }));
              }}
            />{" "}
            Once a day at or after this time when Orbit is in front. Uses Mac time.
          </label>
        )}
        <RoutineSettings state={state} />
        <label>
          Prioritize{" "}
          <select
            className="max-w-full rounded border bg-background p-1 text-foreground"
            value={prefs.focus ?? ""}
            onChange={(e) => {
              const focus = e.currentTarget.value;
              update((p) => ({ ...p, focus }));
            }}
          >
            <option value="">All projects equally</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={!!prefs.related}
            onChange={() => update((p) => ({ ...p, related: !p.related }))}
          />{" "}
          Compare verified work across projects with continuity enabled
        </label>
        {state.error && <p role="alert">{state.error}</p>}
        <WatchPanel state={state} />
        <p>Last seven days · {report}</p>
        {!!prefs.muted?.length && <p>Muted · {prefs.muted.join(", ")}</p>}
        <button className="text-left underline" onClick={reset}>
          Reset dismissals, mutes and history
        </button>
      </div>
    </details>
  );
}

export function localDay(at: number) {
  const d = new Date(at);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}
export function preferredHours(prefs: Preferences, now: number) {
  if (!prefs.learnHours) return;
  const days = Object.entries(prefs.hours ?? {}).filter(
    ([d, h]) => d >= localDay(now - 28 * 86400000) && d < localDay(now) && h.length >= 2,
  );
  if (days.length < 4) return;
  const median = (hours: number[]) => hours.sort((a, b) => a - b)[Math.floor(hours.length / 2)]!;
  const start = median(days.map(([, h]) => Math.min(...h)));
  const end = Math.min(23, 1 + median(days.map(([, h]) => Math.max(...h))));
  const time = (n: number) => String(n).padStart(2, "0") + ":00";
  return start < end ? { start: time(start), end: time(end), days: days.length } : undefined;
}
export function RoutineSettings({ state }: { state: Controls }) {
  const { prefs, now, update } = state;
  const hours = preferredHours(prefs, now);
  return (
    <>
      <label>
        <input
          type="checkbox"
          checked={!!prefs.evening}
          onChange={() => update((p) => ({ ...p, evening: p.evening ? "" : "18:00" }))}
        />{" "}
        End-of-day review
      </label>
      {prefs.evening && (
        <label>
          Review at{" "}
          <input
            type="time"
            value={prefs.evening}
            className="rounded border bg-background p-1 text-foreground"
            onChange={(e) => {
              const evening = e.target.value;
              if (evening) update((p) => ({ ...p, evening }));
            }}
          />
        </label>
      )}
      <label>
        <input
          type="checkbox"
          checked={!!prefs.learnHours}
          onChange={() => update((p) => ({ ...p, learnHours: !p.learnHours, hours: {} }))}
        />{" "}
        Learn my working hours on this Mac
      </label>
      {prefs.learnHours && (
        <p>Only active hours in Orbit are kept for four weeks. Turning this off clears them.</p>
      )}
      {hours ? (
        <div>
          Typical hours · {hours.start}–{hours.end} across {hours.days} days.{" "}
          <button
            type="button"
            className="underline"
            onClick={() => update((p) => ({ ...p, daily: hours.start, evening: hours.end }))}
          >
            Use for both reminders
          </button>
        </div>
      ) : (
        prefs.learnHours && (
          <p>Suggestions start after four days with activity in two or more hours.</p>
        )
      )}
    </>
  );
}
export function PlanningMemory() {
  const state = useAssistance();
  const { prefs } = state;
  if (!state.env) return null;
  return (
    <details className="space-y-2 text-xs text-muted-foreground">
      <summary className="cursor-pointer">Planning preferences</summary>
      <div className="grid gap-2">
        <p>
          Morning · {prefs.daily || "Off"} · Evening · {prefs.evening || "Off"}
        </p>
        <RoutineSettings state={state} />
        <button
          className="text-left underline"
          onClick={() =>
            state.update((p) => ({
              ...p,
              plan: {},
              events: [],
              hours: {},
              lastPlan: { at: 0, rows: {} },
            }))
          }
        >
          Clear plan priorities and learned history
        </button>
        {state.error && <p role="alert">{state.error}</p>}
      </div>
    </details>
  );
}
