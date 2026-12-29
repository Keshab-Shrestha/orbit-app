import { Link, useNavigate } from "@tanstack/react-router";
import { ThreadId, type EnvironmentId } from "@orbit/contracts";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { macDesktop } from "../lib/macDefaults";
import { Button } from "../components/ui/button";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import type { useProjects, useThreadShells } from "../state/entities";
import { useOrbitQuery, type OrbitApi } from "../orbit/api";
import { TimelineButton } from "../orbit/automations/ExecutionTimeline";
import { runView } from "../orbit/helpers/taskRun";
import { useTaskRunViews } from "../orbit/helpers/useTaskRunViews";
import { useInbox } from "../orbit/inbox/useInbox";
import { ErrorLine } from "../orbit/ui";
import { Craft } from "./Craft";
import { nameHue } from "./hues";
import { agentLooks, type AgentLook } from "./teams";
import { byDay, hourTicks, placeMarks, type Mark, type PlacedMark } from "./runTrack";
import "./activity.css";

type Chat = {
  readonly thread: ReturnType<typeof useThreadShells>[number];
  readonly state: { readonly label: string; readonly tone: "danger" | "idle" | "warn" | "live" };
};
type Work = {
  readonly id: string;
  readonly who: string;
  readonly look: AgentLook;
  readonly title: string;
  readonly detail: string;
  readonly state: "working" | "waiting" | "failed";
  readonly since: number;
  readonly open: () => void;
};

const HOUR = 3_600_000;
const WINDOWS = [3, 12, 24] as const;
const TICK_HOURS = { 3: 1, 12: 2, 24: 4 } as const;
const FIRST_ROWS = 12;
const FIRST_DAYS = 7;
const RUN_LIMIT = 50;
const ORDER = { working: 0, waiting: 1, failed: 2 } as const;
const STATE_WORDS = { working: "Working", waiting: "Needs you", failed: "Failed", done: "Done", stopped: "Stopped" } as const;

const loadAgents = (api: OrbitApi) => api.agents.list();
const loadTasks = (api: OrbitApi) => api.tasks.list();
const clock = (time: number) => new Date(time).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const percent = (part: number) => (part * 100).toFixed(3) + "%";

function lasted(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return minutes + " min";
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? hours + "h " + (minutes % 60) + "m" : Math.floor(hours / 24) + " days";
}

/** Moves the track forward. A hidden window does not need it. */
function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 5000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function Numbers({ items }: { readonly items: ReadonlyArray<{ readonly name: string; readonly value: number; readonly state?: string; readonly inbox?: boolean }> }) {
  return (
    <ul className="act-numbers">
      {items.map(({ name, value, state, inbox }) => {
        const text = <><b>{value}</b> <span>{name}</span></>;
        return (
          <li key={name} data-state={value > 0 ? state : "zero"}>
            {inbox ? <Link to="/orbit/work" search={{ tab: "inbox" }} title="Open Inbox">{text}</Link> : text}
          </li>
        );
      })}
    </ul>
  );
}

function Ticks({ ticks, from, to, label }: { readonly ticks: ReadonlyArray<number>; readonly from: number; readonly to: number; readonly label: (time: number) => string }) {
  return (
    <div className="act-ticks" aria-hidden>
      {ticks.map((time) => <i key={time} style={{ left: percent((time - from) / (to - from)) }}><span>{label(time)}</span></i>)}
    </div>
  );
}

/** Finished work as small lights. A bar shows how long the work took, when that is known. */
function Marks({ marks }: { readonly marks: ReadonlyArray<PlacedMark> }) {
  const levels = Math.max(1, ...marks.map((mark) => mark.level + 1));
  return (
    <div className="act-marks" style={{ "--levels": levels } as CSSProperties}>
      {marks.map((mark) => (
        <button
          type="button"
          key={mark.id}
          data-state={mark.state}
          data-side={mark.left + mark.width > 0.6 ? "end" : "start"}
          aria-label={[mark.title, STATE_WORDS[mark.state], mark.detail].join(". ")}
          style={{ left: percent(mark.left), width: percent(mark.width), "--level": mark.level } as CSSProperties}
          onClick={mark.open}
        >
          <i />
          <span className="act-tip" aria-hidden><strong>{mark.title}</strong><small>{STATE_WORDS[mark.state]} · {mark.detail}</small></span>
        </button>
      ))}
    </div>
  );
}

/** The work of the owner's Mac, from the same places that the Inbox, the Board and the chats read. */
function useOpeners(machine: EnvironmentId | null) {
  const navigate = useNavigate();
  return {
    task: (id: string) => () => void navigate({ to: "/orbit/work", search: { tab: "board" }, hash: id }),
    inbox: (id: string | undefined) => () => void navigate({ to: "/orbit/work", search: { tab: "inbox" }, ...(id ? { hash: id } : {}) }),
    chat: (threadId: string, environmentId = machine) => () => {
      if (environmentId) void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId: ThreadId.make(threadId) } });
    },
  };
}

/** What runs now: one line for each piece of work. The line ends at the present and moves with it. */
export function LiveBoard({ machine, hasTasks, chats, projects, tabs }: {
  readonly machine: EnvironmentId | null;
  /** Board tasks live on the owner's Mac only. */
  readonly hasTasks: boolean;
  readonly chats: ReadonlyArray<Chat>;
  readonly projects: ReturnType<typeof useProjects>;
  readonly tabs: ReactNode;
}) {
  const now = useNow();
  const open = useOpeners(machine);
  const inbox = useInbox();
  const agents = useOrbitQuery(["agents"], loadAgents);
  const runs = useTaskRunViews().byTask;
  const [hours, setHours] = useState<(typeof WINDOWS)[number]>(12);
  const [isLong, setIsLong] = useState(false);

  const names = new Map(agents.data?.map((agent) => [agent.id, agent.name]));
  const nameOf = (id: string | null) => (id && names.get(id)) || "No agent";
  const looks = agentLooks(agents.data ?? []);
  const lookOf = (id: string | null): AgentLook => (id && looks.get(id)) || { craft: "rocket", hue: nameHue(nameOf(id)) };
  const tasks = hasTasks ? inbox.tasks : [];
  const pending = hasTasks ? inbox.decisions.pending : [];
  const asked = new Set<string>(pending.flatMap((row) => (row.task ? [row.task.id] : [])));
  const running = tasks.filter((task) => task.state === "running" && !asked.has(task.id));
  const shownThreads = new Set<string>([
    ...pending.flatMap((row) => (row.thread ? [row.thread] : [])),
    ...running.flatMap((task) => runs.get(task.id)?.run.threadId ?? []),
  ]);
  const rows: Work[] = [
    ...running.map((task): Work => {
      const run = runs.get(task.id)?.run;
      const known = Math.min(Date.parse(task.createdAt), Date.parse(task.updatedAt));
      return {
        id: task.id, who: nameOf(task.agentId), look: lookOf(task.agentId), title: task.title, state: "working",
        detail: run ? "Open chat" : "Open task",
        since: run?.startedAt ? Date.parse(run.startedAt) : known,
        open: run ? open.chat(run.threadId) : open.task(task.id),
      };
    }),
    ...pending.map((row): Work => ({
      id: row.id, who: row.task ? nameOf(row.task.agentId) : row.group, look: lookOf(row.task?.agentId ?? null), title: row.title, detail: row.reason,
      state: row.task?.state === "failed" ? "failed" : "waiting",
      since: Date.parse(row.time),
      open: row.thread ? open.chat(row.thread) : open.inbox(row.task?.id),
    })),
    ...chats.filter((chat) => chat.state.tone !== "idle" && !shownThreads.has(chat.thread.id)).map(({ thread, state }): Work => {
      const run = thread.latestRun;
      const project = projects.find((p) => p.id === thread.projectId && p.environmentId === thread.environmentId);
      const isLive = state.tone === "live";
      return {
        id: thread.environmentId + thread.id, who: project?.title ?? "Chat", look: { craft: "base", hue: nameHue(project?.title ?? "Chat") }, title: thread.title, detail: state.label,
        state: isLive ? "working" : state.tone === "warn" ? "waiting" : "failed",
        since: Date.parse((isLive ? (run?.startedAt ?? run?.requestedAt) : run?.completedAt) ?? thread.updatedAt),
        open: open.chat(thread.id, thread.environmentId),
      };
    }),
  ].toSorted((a, b) => ORDER[a.state] - ORDER[b.state] || b.since - a.since);

  const from = now - hours * HOUR;
  const done = tasks.filter((task) => task.state === "done");
  const today = new Date(now).setHours(0, 0, 0, 0);
  const marks = placeMarks(done.map((task): Mark => {
    const start = runs.get(task.id)?.run.startedAt ?? task.createdAt;
    const end = Date.parse(task.updatedAt);
    return {
      id: task.id, title: task.title, state: "done", end, start: Date.parse(start) < end ? Date.parse(start) : null,
      detail: nameOf(task.agentId) + " · " + clock(end), open: open.task(task.id),
    };
  }), from, now);
  const next = tasks.filter((task) => task.state === "queued");
  const held = tasks.filter((task) => task.state === "held");
  const visible = isLong ? rows : rows.slice(0, FIRST_ROWS);
  const isLoading = hasTasks && inbox.status === "loading";
  const isQuiet = !isLoading && rows.length === 0;

  return (
    <>
      <div className="act-top">
        <Numbers items={[
          { name: "working", value: rows.filter((row) => row.state === "working").length, state: "working" },
          { name: "need you", value: rows.filter((row) => row.state !== "working").length, state: "waiting", inbox: true },
          { name: "paused", value: held.length },
          { name: "done today", value: done.filter((task) => Date.parse(task.updatedAt) >= today).length },
        ]} />
        {tabs}
      </div>
      {hasTasks && inbox.status === "error" && <ErrorLine onRetry={inbox.reload}>{inbox.loadError ?? "The work could not load."}</ErrorLine>}
      <section className="act-board" aria-label="Work now" data-quiet={isQuiet || undefined}>
        <header>
          <h2>Now <time>{clock(now)}</time></h2>
          <div className="sky-choice" role="group" aria-label="Time shown">
            {WINDOWS.map((value) => <button type="button" key={value} aria-pressed={hours === value} onClick={() => setHours(value)}>{value} h</button>)}
          </div>
        </header>
        <div className="act-track">
          <Ticks ticks={hourTicks(from, now, TICK_HOURS[hours])} from={from} to={now} label={clock} />
          {isLoading && <p className="act-note" role="status">Reading the work…</p>}
          {isQuiet && (
            <div className="act-quiet">
              <h3>Nothing runs now</h3>
              <p>Start a chat or give an agent a task. The work moves along this line while it runs.</p>
              <div>
                <Button size="orbit" render={<Link to="/" />}>Start a chat</Button>
                <Button size="orbit" variant="outline" render={<Link to="/orbit/agents" />}>Give an agent a task</Button>
              </div>
            </div>
          )}
          <ol>
            {visible.map((row) => {
              const left = Math.max(0, (row.since - from) / (now - from));
              return (
                <li key={row.id}>
                  <button type="button" className="act-row" data-state={row.state} onClick={row.open}
                    aria-label={[row.who, row.title, STATE_WORDS[row.state], row.detail, "since " + clock(row.since)].join(". ")}>
                    <span className="act-who">{row.who}</span>
                    <span className="act-lane">
                      <i className="act-tail" data-cut={row.since < from || undefined} style={{ left: percent(Math.min(left, 0.985)) }}><b /></i>
                      <span className="act-title"><small>{row.detail} · since {clock(row.since)}</small><span>{row.title}</span></span>
                      <Craft kind={row.look.craft} size={30} name={row.who} hue={row.look.hue} state={row.state} />
                    </span>
                    <span className="act-time">{lasted(now - row.since)}</span>
                  </button>
                </li>
              );
            })}
          </ol>
          {marks.length > 0 && <div className="act-line"><span className="act-who">Finished</span><Marks marks={marks} /><span className="act-time">{marks.length}</span></div>}
        </div>
        {(rows.length > FIRST_ROWS || next.length > 0 || held.length > 0) && (
          <footer>
            {rows.length > FIRST_ROWS && <button type="button" className="bt-action" aria-expanded={isLong} onClick={() => setIsLong(!isLong)}>{isLong ? "Show less" : "Show all " + rows.length}</button>}
            {[{ name: "Up next", list: next }, { name: "Paused", list: held }].map(({ name, list }) => list.length > 0 && (
              <div key={name} className="act-queue">
                <h3>{name} <span>{list.length}</span></h3>
                <ul>{list.map((task) => <li key={task.id}><button type="button" title={nameOf(task.agentId) + " · " + task.title} onClick={open.task(task.id)}>{task.title}</button></li>)}</ul>
              </div>
            ))}
          </footer>
        )}
      </section>
    </>
  );
}

/** Finished work, one line for each day. */
export function HistoryBoard({ machine, hasTasks, tabs }: { readonly machine: EnvironmentId | null; readonly hasTasks: boolean; readonly tabs: ReactNode }) {
  const now = useNow();
  const open = useOpeners(machine);
  const tasks = useOrbitQuery(["tasks"], loadTasks);
  const agents = useOrbitQuery(["agents"], loadAgents);
  const query = useEnvironmentQuery(machine ? serverEnvironment.taskRuns({ environmentId: machine, input: { history: { limit: RUN_LIMIT } } }) : null);
  const [isLong, setIsLong] = useState(false);
  const names = new Map(agents.data?.map((agent) => [agent.id, agent.name]));
  const nameOf = (id: string | null) => (id && names.get(id)) || "No agent";
  const runs = query.data?.runs ?? [];
  const recorded = new Set(runs.map((run) => run.taskId));
  const marks: Mark[] = [
    ...runs.flatMap((run): Mark[] => {
      const details = run.history;
      if (!details?.completedAt) return [];
      const view = details.status ? runView(details.status, false) : null;
      const start = Date.parse(run.startedAt);
      const end = Date.parse(details.completedAt);
      return [{
        id: run.id, title: details.title ?? "Agent task", start, end: Math.max(start, end),
        state: view?.tone === "danger" ? "failed" : view?.tone === "success" ? "done" : "stopped",
        detail: nameOf(run.agentId) + " · " + clock(start) + " to " + clock(end) + " · " + lasted(end - start),
        open: details.available ? open.chat(run.threadId) : open.task(run.taskId),
      }];
    }),
    // A task without a saved run still shows when it finished.
    ...(hasTasks ? (tasks.data ?? []) : []).flatMap((task): Mark[] => {
      if ((task.state !== "done" && task.state !== "failed") || recorded.has(task.id)) return [];
      const end = Date.parse(task.updatedAt);
      return [{ id: task.id, title: task.title, state: task.state, start: null, end, detail: nameOf(task.agentId) + " · " + clock(end), open: open.task(task.id) }];
    }),
  ];
  const days = byDay(marks);
  const visible = isLong ? days : days.slice(0, FIRST_DAYS);
  const today = new Date(now).setHours(0, 0, 0, 0);
  const latest = days[0]?.from === today ? days[0].marks : [];
  const axis = days[0] ?? { from: today, to: today + 24 * HOUR };
  const isLoading = tasks.status === "loading" || (machine !== null && !query.data && !query.error);
  const dayName = (from: number) => (from === today ? "Today" : from === new Date(today).setDate(new Date(today).getDate() - 1) ? "Yesterday" : new Date(from).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }));
  return (
    <>
      <div className="act-top">
        <Numbers items={[
          { name: "done today", value: latest.filter((mark) => mark.state === "done").length, state: "done" },
          { name: "failed today", value: latest.filter((mark) => mark.state === "failed").length, state: "failed" },
          { name: days.length === 1 ? "day with work" : "days with work", value: days.length },
        ]} />
        {tabs}
      </div>
      <section className="act-board" aria-label="Finished work by day" data-quiet={(!isLoading && days.length === 0) || undefined}>
        <header>
          <h2>Finished work</h2>
          {macDesktop && hasTasks && <TimelineButton />}
        </header>
        <div className="act-track" data-days="">
          <Ticks ticks={hourTicks(axis.from, axis.to, 4)} from={axis.from} to={axis.to} label={clock} />
          {isLoading && <p className="act-note" role="status">Reading the history…</p>}
          {!isLoading && days.length === 0 && <div className="act-quiet"><h3>No finished work yet</h3><p>Each finished run becomes a light on its day.</p></div>}
          <ol>
            {visible.map((day) => (
              <li key={day.from} className="act-line">
                <span className="act-who">{dayName(day.from)}</span>
                <Marks marks={day.marks} />
                <span className="act-time">{day.marks.length}</span>
              </li>
            ))}
          </ol>
        </div>
        {(days.length > FIRST_DAYS || query.data?.more) && (
          <footer>
            {days.length > FIRST_DAYS && <button type="button" className="bt-action" aria-expanded={isLong} onClick={() => setIsLong(!isLong)}>{isLong ? "Show less" : "Show all " + days.length + " days"}</button>}
            {query.data?.more && <p className="act-note">The picture shows the last {RUN_LIMIT} runs. Older runs are in the list.</p>}
          </footer>
        )}
      </section>
    </>
  );
}
