import { useWatchAccess, useWatchPulse, useWatchRefresh, watchFeedback } from "./WatchPanel";
import { ProjectMacWorkflow } from "../computer/MacWorkflow";
import { offerWorkflow } from "../automations/workflowHandoff";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  type ThreadId,
  type PersonalBriefing,
  type PersonalHint,
} from "@orbit/contracts";
import { threadKey } from "@orbit/client-runtime/state/entities";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState, useRef } from "react";
import { useHiddenThreadKeys, useProjects } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { macDesktop } from "../../lib/macDefaults";
import { toastManager } from "../../components/ui/toast";
import { isQuiet, quietHours } from "../voice/narration";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { useOperations } from "../automations/operationFeed";
import { localDay, useAssistance, SuggestionControls, type PlanChoice } from "./Assistance";

type Assistance = ReturnType<typeof useAssistance>;
type Options = {
  limit: number;
  thread?: ThreadId | undefined;
  enabled?: boolean;
  exclude?: readonly string[];
  skipLearning?: boolean;
};
async function loadBriefing(body: string, signal: AbortSignal): Promise<PersonalBriefing> {
  const response = await fetch("/api/rag/personal-briefing", {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body,
    signal,
  });
  if (!response.ok) throw new Error("Briefing unavailable");
  return response.json();
}
export function usePersonalHints(state: Assistance, options: Options) {
  const { env, prefs, quiet, now } = state;
  const { thread, limit, enabled = true, exclude = [], skipLearning } = options;
  const operate = useEnvironmentScope(env, AuthOrchestrationOperateScope);
  const settings = useEnvironmentScope(env, AuthSettingsWriteScope);
  const hidden = useHiddenThreadKeys();
  const projects = useProjects();
  const navigate = useNavigate();
  const active = macDesktop && env && enabled && operate && settings && !quiet && !prefs.off;
  const watchAccess = useWatchAccess(state);
  const version = useWatchRefresh();
  const monitoring = !thread && prefs.monitor && watchAccess;
  const body = JSON.stringify({
    thread,
    related: !thread && !!prefs.related,
    ...(monitoring ? { watch: JSON.parse(watchAccess) } : {}),
  });
  const operations = useOperations(!!active && !thread);
  const changes = operations.rows
    .map((row) => [row.id, row.attention, row.state, row.done, row.verified, row.blocked].join(":"))
    .join("|");
  const scope = active ? JSON.stringify([env, body, monitoring ? version : 0]) : "";
  const [result, setResult] = useState<{ scope: string; data: PersonalBriefing } | null>(null);
  const checking = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!scope) {
      setResult(null);
      return;
    }
    let pending: AbortController | undefined;
    let lastFetch = 0;
    const refresh = () => {
      if (document.hidden || !document.hasFocus() || pending || Date.now() - lastFetch < 10000)
        return;
      lastFetch = Date.now();
      const controller = new AbortController();
      pending = controller;
      void loadBriefing(body, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted)
            setResult((old) =>
              old?.scope === scope && old.data.asOf > data.asOf ? old : { scope, data },
            );
        })
        .catch(() => {
          if (!controller.signal.aborted) setResult(null);
        })
        .finally(() => {
          pending = undefined;
        });
    };
    refresh();
    const timer = window.setInterval(refresh, 60000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      pending?.abort();
      checking.current?.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [scope, body]);
  useEffect(() => {
    if (!scope || thread || !changes) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      if (document.hidden || !document.hasFocus()) return;
      void loadBriefing(body, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted)
            setResult((old) =>
              old?.scope === scope && old.data.asOf > data.asOf ? old : { scope, data },
            );
        })
        .catch(() => {});
    }, 1200);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [changes, scope, thread, body]);
  const titles = new Map<string, string>(
    projects.filter((p) => p.environmentId === env).map((p) => [p.id, p.title]),
  );
  const visible = (h: PersonalHint) => {
    const s = h.source;
    if (!env || !state.allowed(h.id, h.topic) || (h.project && !titles.has(h.project)))
      return false;
    if (
      h.relatedThreads?.some((id) =>
        hidden.has(threadKey({ environmentId: env, threadId: id as ThreadId })),
      )
    )
      return false;
    if (h.tasks?.some((id) => exclude.includes(id) || !state.allowed(id, "Assignment")))
      return false;
    if (
      s.kind === "thread" &&
      hidden.has(threadKey({ environmentId: env, threadId: s.id as ThreadId }))
    )
      return false;
    if (s.kind === "task" && (exclude.includes(s.id) || !state.allowed(s.id, "Assignment")))
      return false;
    return !(skipLearning && s.kind === "learning");
  };
  const ranked = (data: PersonalBriefing) => {
    const seen = new Set<string>();
    return data.items
      .filter(visible)
      .map((h) => {
        const key = h.planKey ?? h.id;
        const saved = prefs.plan?.[key];
        const today = localDay(now);
        const choice =
          saved &&
          now - saved.at < 30 * 86400000 &&
          (saved.choice === "Pinned" || localDay(saved.at) === today)
            ? saved.choice
            : undefined;
        const decision = !!h.decision;
        const postponed = choice === "Tomorrow" && !decision && h.weight < 90;
        const carried =
          !!(h.updated && localDay(h.updated) < today && h.topic === "Plan") ||
          !!(prefs.lastPlan?.rows[key] && localDay(prefs.lastPlan.at) < today);
        const favorite = !!h.project && prefs.focus === h.project;
        const feedback = (prefs.events ?? [])
          .filter((e) => e.topic === h.topic && now - e.at < 7 * 86400000)
          .reduce((sum, e) => sum + (e.verb === "Opened" ? 1 : e.verb === "Dismissed" ? -1 : 0), 0);
        const boost = h.weight >= 90 ? 0 : (favorite ? 5 : 0) + Math.max(-2, Math.min(2, feedback));
        return {
          ...h,
          key,
          choice,
          postponed,
          carried,
          score:
            (decision ? 400 : h.weight >= 90 ? 300 : choice === "Pinned" ? 200 : 0) +
            h.weight +
            boost +
            (choice === "Earlier" ? 25 : choice === "Later" ? -25 : 0),
          projectTitle: titles.get(h.project ?? ""),
          why:
            h.why +
            (choice ? " Plan preference · " + choice + "." : "") +
            (carried ? " Work carried forward." : "") +
            (favorite && h.weight < 90 ? " You prioritized this project." : "") +
            (feedback !== 0 && h.weight < 90
              ? " Recent opens and dismissals also affect its position."
              : ""),
        };
      })
      .sort((a, b) => b.score - a.score)
      .filter((h) => {
        const key = h.planKey ?? ("id" in h.source ? JSON.stringify(h.source) : h.topic);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  };
  const data =
    scope && result?.scope === scope && now - result.data.asOf < 120000 ? result.data : null;
  const all = data ? ranked(data) : [];
  const available = all.filter((h) => !h.postponed);
  const items = available.slice(0, limit);
  const deferred = all.filter((h) => h.postponed);
  const progress = all.filter((h) => h.progress);
  const snapshot = Object.fromEntries(
    progress.map((h) => [h.key, { done: h.progress!.done, decision: !!h.decision }]),
  );
  const previous = prefs.lastPlan;
  const advanced = progress.reduce(
    (n, h) => n + Math.max(0, h.progress!.done - (previous?.rows[h.key]?.done ?? h.progress!.done)),
    0,
  );
  const pending = progress.reduce(
    (n, h) => n + Math.max(0, h.progress!.total - h.progress!.done),
    0,
  );
  const finished = Object.entries(data?.settled ?? {}).reduce(
    (n, [key, total]) =>
      n +
      (!snapshot[key] && previous?.rows[key] ? Math.max(0, total - previous.rows[key]!.done) : 0),
    0,
  );
  const changesSince = previous?.at && now > previous.at ? advanced + finished : 0;
  const markReviewed = () =>
    state.update((p) => ({ ...p, lastPlan: { at: Date.now(), rows: snapshot } }));
  const latest = useRef(available);
  useEffect(() => {
    latest.current = available;
  });
  async function follow(h: PersonalHint, draft = false) {
    if (!env || !scope) return "Suggestion unavailable.";
    checking.current?.abort();
    const controller = new AbortController();
    checking.current = controller;
    try {
      const data = await loadBriefing(body, controller.signal);
      if (controller.signal.aborted) return "Cancelled.";
      setResult({ scope, data });
      if (
        !latest.current.some((i) => i.id === h.id) ||
        !ranked(data).some(
          (i) =>
            !i.postponed && i.id === h.id && JSON.stringify(i.source) === JSON.stringify(h.source),
        )
      ) {
        const title = "This suggestion is no longer current.";
        toastManager.add({ title });
        return title;
      }
      const s = h.source;
      switch (s.kind) {
        case "operation":
          await navigate({
            to: "/orbit/automations",
            search: { tab: "workflows" },
            hash: "batch-" + s.id,
          });
          break;
        case "task":
          if (draft && h.topic === "Routine" && h.project && h.steps?.length) {
            const fresh = data.items.find((i) => i.id === h.id);
            if (
              !fresh ||
              fresh.project !== h.project ||
              JSON.stringify(fresh.steps) !== JSON.stringify(h.steps)
            )
              return "Review the latest suggestion.";
            offerWorkflow({
              environment: env,
              project: h.project,
              name: h.title.replace(/^Repeat work · /, ""),
              parts: h.steps,
              text: h.steps.join(" then "),
            });
            await navigate({ to: "/orbit/automations", search: { tab: "workflows" } });
            break;
          }
          await navigate({ to: "/orbit/work", search: { tab: "board" }, hash: s.id });
          break;
        case "workflow":
          await navigate({
            to: "/orbit/automations",
            search: { tab: "workflows", automation: s.id },
          });
          break;
        case "thread":
          await navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId: env, threadId: s.id as ThreadId },
          });
          break;
        case "resources":
          await navigate({ to: "/settings/about", search: { tab: "diagnostics" }, hash: "processes" });
          break;
        case "learning":
          await navigate({
            to: "/orbit/work",
            search: { tab: "inbox" },
            hash: "improvement-review",
          });
          break;
        case "schedules":
          await navigate({ to: "/orbit/automations", search: { tab: "schedules" } });
          break;
      }
      if (h.watch) void watchFeedback(watchAccess, h, "open").catch(() => undefined);
      state.record(h.id, h.topic, "Opened");
      return h.title;
    } catch {
      if (controller.signal.aborted) return "Cancelled.";
      const title = "Couldn’t check the source. Try again shortly.";
      toastManager.add({ title });
      return title;
    }
  }
  function feedback(item: PersonalHint, action: "dismiss" | "snooze" | "useful") {
    void watchFeedback(watchAccess, item, action).catch(() =>
      toastManager.add({ title: "Could not update incident history. Refresh the briefing." }),
    );
  }
  return {
    items,
    follow,
    feedback,
    state,
    data,
    available,
    deferred,
    changesSince,
    markReviewed,
    pending,
  };
}
type Personal = ReturnType<typeof usePersonalHints>;
const linkStyle = "text-xs font-medium text-[var(--orbit-live)] hover:underline";
function PlanControls({
  personal,
  item,
  number,
}: {
  personal: Personal;
  item: Personal["items"][number];
  number: number;
}) {
  const choose = (value?: PlanChoice) => personal.state.prioritize(item.key, value);
  const options: { label: string; value?: PlanChoice; phrase: string }[] = [
    { label: "Pin", value: "Pinned", phrase: "pin suggestion" },
    { label: "Move up", value: "Earlier", phrase: "prioritize suggestion" },
    { label: "Move down", value: "Later", phrase: "lower suggestion" },
    { label: "Tomorrow", value: "Tomorrow", phrase: "postpone suggestion" },
    { label: "Reset", phrase: "reset suggestion" },
  ];
  const choices = options.filter(
    (o) =>
      o.value !== item.choice && ((!item.decision && item.weight < 90) || o.value !== "Tomorrow"),
  );
  useVoiceActions(
    choices.map((o) => ({ phrases: [o.phrase + " " + number], run: () => choose(o.value) })),
  );
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">Plan · {item.choice ?? "Automatic"}</summary>
      <div className="flex flex-wrap gap-3 py-2">
        {choices.map((o) => (
          <button type="button" key={o.label} className={linkStyle} onClick={() => choose(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
      <p>
        Changes the briefing order only. Decisions and imminent deadlines stay first. Approved work
        continues.
      </p>
    </details>
  );
}
function remainingMinutes(end: string, time: Date) {
  return Math.max(
    0,
    Number(end.slice(0, 2)) * 60 + Number(end.slice(-2)) - time.getHours() * 60 - time.getMinutes(),
  );
}

export function PlanOverview({ personal }: { personal: Personal }) {
  const { data, available, deferred, state, pending, changesSince } = personal;
  const prior = state.prefs.lastPlan;
  const time = new Date(state.now);
  const evening =
    String(time.getHours()).padStart(2, "0") + ":" + String(time.getMinutes()).padStart(2, "0") >=
    (state.prefs.evening || "18:00");
  const open = available.filter((h) => h.stage === "Now" || h.stage === "Next");
  const watching = available.filter((h) => h.stage === "Watching");
  const tomorrow = [
    ...deferred,
    ...available.filter(
      (h) => h.topic === "Plan" || h.topic === "Follow-up" || h.topic === "Deadline",
    ),
  ];
  const estimated = available.filter((h) => h.source.kind === "thread" && h.minutes && h.progress);
  const effort = estimated.reduce((sum, h) => sum + (h.minutes ?? 0), 0);
  const end = state.prefs.evening || "18:00";
  const minutesLeft = remainingMinutes(end, time);
  const exceeds =
    effort > 0 &&
    data?.capacity != null &&
    data.capacity >= 0 &&
    minutesLeft > 0 &&
    effort > minutesLeft * data.capacity;
  const summary = [
    (data?.completed ?? 0) + " batches completed today",
    (data?.verified ?? 0) + " items independently verified in those batches",
    pending + " unfinished items in the plan",
    data?.intelligence,
  ]
    .filter(Boolean)
    .join(" · ");
  useVoiceActions(
    data
      ? [
          { phrases: ["read my day review", "review my day"], run: () => summary },
          {
            phrases: ["read tomorrow's plan"],
            run: () => tomorrow.map((h) => h.title).join(". ") || "No carryover in this plan.",
          },
        ]
      : [],
  );
  if (!data) return null;
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p>
        {open.length} priorities · {watching.length} watching
        {data.capacity != null && data.capacity >= 0
          ? " · Mac limit " + data.capacity + " concurrent runs"
          : ""}
      </p>
      {data.intelligence && <p>{data.intelligence}</p>}
      {effort > 0 && (
        <p>
          Estimated work · {effort} agent minutes across {estimated.length} goals with enough
          history.
        </p>
      )}
      {exceeds && (
        <p>
          At current capacity the estimated work exceeds the time before {end}. Protect deadlines
          and review what can wait.
        </p>
      )}
      <details open={evening || undefined} className="space-y-2">
        <summary className="cursor-pointer font-medium text-foreground">
          Day review and tomorrow {changesSince > 0 ? "· " + changesSince + " more items done" : ""}
        </summary>
        <p>{summary}</p>
        {prior?.at ? (
          <p>
            Since {new Date(prior.at).toLocaleString()} · {changesSince} additional results in
            tracked plans.
          </p>
        ) : null}
        <p>Tomorrow · Orbit will recheck remaining work before carrying it forward.</p>
        {tomorrow.map((h) => (
          <p key={h.key} className="break-words">
            {h.title}
            {h.postponed && (
              <>
                {" "}
                ·{" "}
                <button className={linkStyle} onClick={() => state.prioritize(h.key)}>
                  Bring back today
                </button>
              </>
            )}
          </p>
        ))}

        <button className={linkStyle} onClick={personal.markReviewed}>
          Mark progress reviewed
        </button>
      </details>
    </div>
  );
}
export function PersonalSuggestions({
  personal,
  compact = false,
}: {
  personal: ReturnType<typeof usePersonalHints>;
  compact?: boolean;
}) {
  const [more, setMore] = useState(false);
  const list = more && !compact ? personal.available : personal.items;
  useVoiceTarget(list.length ? JSON.stringify(list.map((h) => h.key)) : null);
  return (
    <>
      {list.map((h, index) => (
        <section
          key={h.id}
          aria-label={h.topic}
          className={
            compact
              ? "space-y-2 rounded-lg border p-2"
              : "space-y-2 rounded-(--surface-radius) border border-(--surface-border) bg-muted/30 p-3"
          }
        >
          <h3 className="text-xs font-medium text-[var(--orbit-live)] [overflow-wrap:anywhere]">
            {[
              !compact && h.stage,
              h.topic === "Plan" && h.stage && !compact ? null : h.topic,
              h.projectTitle,
            ]
              .filter(Boolean)
              .join(" · ")}
          </h3>
          <p className="text-sm font-medium [overflow-wrap:anywhere]">{h.title}</p>
          {h.progress && (
            <div className="space-y-1 text-xs text-muted-foreground">
              <div className="h-1 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full bg-[var(--orbit-live)]"
                  style={{ width: (100 * h.progress.done) / Math.max(1, h.progress.total) + "%" }}
                />
              </div>
              <p>
                {h.progress.done}/{h.progress.total} done
                {h.progress.verified !== undefined ? " · " + h.progress.verified + " verified" : ""}
                {h.minutes
                  ? " · ~" +
                    h.minutes +
                    (h.source.kind === "operation" ? " min left" : " agent min")
                  : ""}
                {h.carried ? " · Carried forward" : ""}
              </p>
              {h.source.kind === "operation" && h.steps?.[1] && <p>{h.steps[1]}</p>}
            </div>
          )}
          {!compact && !h.watch && h.project && personal.state.env && (
            <ProjectMacWorkflow
              project={h.project}
              environment={personal.state.env}
              seed={h.title}
            />
          )}
          {!compact && <PlanControls personal={personal} item={h} number={index + 1} />}
          {!!h.steps?.length && !compact && (
            <details className="text-xs leading-relaxed text-muted-foreground">
              <summary className="cursor-pointer">
                {h.watch?.draft ? "Local diagnosis" : "Suggested steps"}
              </summary>
              <ol className="mt-1 list-decimal space-y-1 pl-4">
                {h.steps.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
            </details>
          )}
          {h.topic === "Routine" && !!h.steps?.length && (
            <button
              className="text-xs font-medium text-[var(--orbit-live)] hover:underline"
              onClick={() => void personal.follow(h, true)}
            >
              Draft workflow
            </button>
          )}
          {!compact && h.watch && (
            <button
              type="button"
              className="text-xs text-[var(--orbit-live)] hover:underline"
              disabled={h.watch.useful}
              onClick={() => personal.feedback(h, "useful")}
            >
              {h.watch.useful ? "Marked useful" : "Mark useful"}
            </button>
          )}
          <SuggestionControls
            feedback={h.watch ? (action) => personal.feedback(h, action) : undefined}
            state={personal.state}
            id={h.id}
            topic={h.topic}
            {...(!compact ? { number: index + 1 } : {})}
            why={h.why}
            follow={() => personal.follow(h)}
          />
        </section>
      ))}
      {!compact && personal.available.length > personal.items.length && (
        <button className={linkStyle} onClick={() => setMore(!more)}>
          {more ? "Show fewer" : "Show all " + personal.available.length + " suggestions"}
        </button>
      )}
    </>
  );
}

export function PersonalBriefingReminder() {
  const assistance = useAssistance();
  useWatchPulse(assistance);
  const { prefs, update, env, now } = assistance;
  const navigate = useNavigate();
  const operate = useEnvironmentScope(env, AuthOrchestrationOperateScope);
  const settings = useEnvironmentScope(env, AuthSettingsWriteScope);
  useEffect(() => {
    if (!env || !settings || !operate || !prefs.learnHours || prefs.off) return;
    let last = "";
    const note = (event: Event) => {
      if (!event.isTrusted || document.hidden || !document.hasFocus()) return;
      const at = Date.now();
      const today = localDay(at);
      const hour = new Date(at).getHours();
      if (last === today + "-" + hour) return;
      last = today + "-" + hour;
      update((p) => {
        if (p.off || !p.learnHours) return p;
        const hours = Object.fromEntries(
          Object.entries(p.hours ?? {}).filter(
            ([d]) => d >= localDay(at - 27 * 86400000) && d <= today,
          ),
        );
        hours[today] = [...new Set([...(hours[today] ?? []), hour])];
        return { ...p, hours };
      });
    };
    window.addEventListener("pointerdown", note, true);
    window.addEventListener("keydown", note, true);
    return () => {
      window.removeEventListener("pointerdown", note, true);
      window.removeEventListener("keydown", note, true);
    };
  }, [env, operate, settings, prefs.learnHours, prefs.off]);
  useEffect(() => {
    if (!env || !operate || !settings || (!prefs.daily && !prefs.evening) || prefs.off) return;
    let disposed = false;
    function deliver() {
      if (disposed || document.hidden || !document.hasFocus()) return;
      const date = new Date();
      const hour = date.getHours();
      const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString();
      const today = local.slice(0, 10);
      const time = local.slice(11, 16);
      const evening = !!prefs.evening && time >= prefs.evening;
      if (
        isQuiet(!!prefs.quiet || quietHours(), hour) ||
        (evening
          ? prefs.reviewed === today
          : !prefs.daily || prefs.delivered === today || time < prefs.daily)
      )
        return;
      let show = false;
      const status = update((p) => {
        if (
          p.off ||
          (evening
            ? p.reviewed === today || !p.evening || time < p.evening
            : p.delivered === today || !p.daily || time < p.daily) ||
          isQuiet(!!p.quiet, hour)
        )
          return p;
        show = true;
        return evening ? { ...p, reviewed: today, delivered: today } : { ...p, delivered: today };
      });
      if (show && status === "Saved")
        toastManager.add({
          title: evening ? "Review today’s progress" : "Your Orbit briefing is ready",
          description: evening
            ? "Check completed work and tomorrow’s carryover."
            : "Review today’s work and upcoming dates.",
          actionProps: {
            children: "Open briefing",
            onClick: () =>
              void navigate({ to: "/orbit/dashboard", hash: "personal-briefing-" + Date.now() }),
          },
        });
    }
    const check = () => {
      if (navigator.locks)
        void navigator.locks
          .request("orbit.daily." + env, { ifAvailable: true }, (lock) => {
            if (lock) deliver();
          })
          .catch(deliver);
      else deliver();
    };
    check();
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      disposed = true;
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [
    env,
    operate,
    settings,
    prefs.daily,
    prefs.delivered,
    prefs.evening,
    prefs.reviewed,
    prefs.off,
    prefs.quiet,
    now,
    navigate,
  ]);
  return null;
}
