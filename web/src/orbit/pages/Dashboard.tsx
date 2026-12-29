import { HomeHero } from "../../sky/HomeHero";
import {OperationLink} from "../automations/OperationProgress";
import { PlanOverview,PersonalSuggestions, usePersonalHints } from "../overview/PersonalBriefing";
import { macDesktop } from "../../lib/macDefaults";
import { useAssistance, SuggestionControls, AssistancePreferences } from "../overview/Assistance";
import { includeRecovery, nextStep } from "../overview/nextStep";
import { useDecisionNavigation } from "../overview/NeedsYouList";
import { MachineActivity } from "../overview/MachineActivity";
import { useHomeStudio } from "../overview/HomeStudio";
import { createPortal } from "react-dom";
import { useWorkerSnapshot, workerAlerts } from "../overview/useWorkerSnapshot";
import { pluginProgress, type TaskRun } from "@orbit/contracts";
import { Modal } from "../helpers/Modal";
import { Button } from "~/components/ui/button";
import { Bell, AudioLines, GitBranchIcon } from "lucide-react";
import { Link, linkOptions, useRouterState } from "@tanstack/react-router";
import { useVoiceRuntime } from "../voice/voiceRuntime";
import { PlaybackToggle } from "../../speech/PlaybackToggle";
import { useSpeechOut } from "../../speech/useSpeechOut";
import { useEffect } from "react";
import { useVoiceActions } from "../voice/voiceActions";
import { useState, type ReactNode } from "react";

import { isChatTask, otherRequests, extraAttention, type ExtraAttention } from "../inbox/inboxModel";
import { useInbox } from "../inbox/useInbox";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useProjects, useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useGoals } from "../helpers/useGoals";
import { groupAttention, homeAttention, type HomeAttentionItem } from "../overview/homeAttention";
import { useOrbitApi, useOrbitQuery, type OrbitApi, type OrbitArea } from "../api";
import { orbitPageMeta } from "../orbitPages";
import { Heatmap } from "../overview/Heatmap";
import { ActiveRunsSection } from "../overview/ActiveRunsCard";
import { NeedsYouList, useDecisionVoice } from "../overview/NeedsYouList";
import { NoticeList } from "../overview/NoticeList";
import { useHomeGit, type HomeGit } from "../overview/useHomeGit";
import { GetStartedCard, GetStartedRestore } from "../onboarding/GetStartedCard";
import { useGetStarted } from "../onboarding/useGetStarted";
import { ErrorLine, QueryView } from "../overview/controls";
import { Skeleton } from "../helpers/controls";
import { OrbitPage, Card, EmptyState, Section } from "../ui";

const NO_RUNS: ReadonlyArray<TaskRun> = [];
const meta = orbitPageMeta("dashboard");

/**
 * Every area that a number on this page comes from, except git (it has its own query, see useHomeGit). A change in one of them loads the page again (ADR-028): the
 * dashboard keeps no copy, so it has no change notice of its own except for a dismissed notice.
 */
const HOME_AREAS: ReadonlyArray<OrbitArea> = [
  "dashboard",
  "agents",
  "tasks",
  "workflows",
  "routines",
  "memory",
  "brain",
  "replies",
];

async function loadHome(api: OrbitApi) {
  const [stats, needsYou, brief, notices] = await Promise.all([
    api.dashboard.stats(),
    api.dashboard.needsYou(),
    api.dashboard.brief(),
    api.dashboard.notices(),
  ]);
  return { stats, needsYou, brief, notices };
}

/** The git block: a placeholder while the first load runs, a retry line on error, else the activity or "not connected". */
function GitBlock({ git }: { readonly git: HomeGit }) {
  if (git.status === "loading") {
    return (
      <Card data-testid="git-loading">
        <Skeleton lines={3} />
      </Card>
    );
  }
  if (git.status === "error")
    return (
      <ErrorLine onRetry={git.reload}>Could not load git activity. {git.error.message}</ErrorLine>
    );
  if (git.data === null) {
    return (
      <EmptyState
        title="Git activity: not connected yet"
        description="Orbit reads agent branches and commits when the workspace is on."
      />
    );
  }
  return (
    <Card className="flex flex-col gap-3">
      <Heatmap
        counts={git.data.commits365 ?? git.data.commits84 ?? git.data.commits14}
        lastDay={git.data.lastDay}
      />
    </Card>
  );
}

function BriefingButton({ summary }: { summary: string }) {
  const voice = useVoiceRuntime();
  const player = useSpeechOut();
  useEffect(() => () => voice?.stopNarration(), [voice]);
  if (!voice) return null;
  const active = player.key === "team-update" && player.phase !== "idle";
  return (
    <span className="ml-auto inline-flex items-center gap-1">
    {active && player.phase === "playing" && <PlaybackToggle paused={player.paused} setPaused={player.setPaused} />}
    <button
      type="button"
      className="text-xs underline underline-offset-4"
      onClick={() => (active ? voice.stopNarration() : voice.read(summary))}
    >
      {active ? "Stop briefing" : "Listen to briefing"}
    </button>
    </span>
  );
}

export type HomeData = Awaited<ReturnType<typeof loadHome>>;

/** The Home page without the loading. It shows only what `data` holds: a missing source says "not connected yet". */
export function HomeView({
  hash,
  toolbarHost,
  inbox,
  data,
  git,
  api,
  workerHealth,
  alerts = [],
  attention: providedAttention,
  runs = NO_RUNS,
  goals = [],
  projects = [],
  extra = [],
  getStarted = null,
  getStartedRestore = null,
  firstChat = false,
}: {
  readonly hash?: string;
  readonly inbox?: ReturnType<typeof useInbox>;
  readonly toolbarHost?: HTMLDivElement | null;
  readonly workerHealth?: ReactNode;
  readonly alerts?: readonly string[];
  readonly data: HomeData;
  readonly git: HomeGit;
  readonly api: OrbitApi;
  readonly attention?: ReadonlyArray<HomeAttentionItem>;
  readonly goals?: ReturnType<typeof useGoals>["goals"];
  readonly projects?: ReturnType<typeof useProjects>;
  readonly runs?: ReadonlyArray<TaskRun>;
  readonly extra?: ReadonlyArray<ExtraAttention>;
  readonly getStarted?: ReactNode;
  readonly getStartedRestore?: ReactNode;
  readonly firstChat?: boolean;
}) {
  const { stats, needsYou, brief, notices } = data;
  const attention: readonly HomeAttentionItem[] = providedAttention ?? needsYou;
  const primary = usePrimaryEnvironmentId();
  const storage = useEnvironmentQuery(macDesktop && primary
    ? serverEnvironment.databaseStorage({environmentId:primary,input:{}}) : null);
  const free = storage.error ? undefined : storage.data?.availableMiB;
  const lowSpace = free !== undefined && free < 2048;
  const capacity = free === undefined ? "Storage reading unavailable." :
    (free < 1024 ? free+" MiB" : (free/1024).toFixed(1)+" GiB")+" free on the volume storing Orbit data.";
  const warning = lowSpace ? capacity+" Free up space before starting large jobs. Saves may fail." : "";
  const {navigate,openExtra,openDecision} = useDecisionNavigation();
  const assistance=useAssistance();
  const topic=(item:HomeAttentionItem)=>item.approval?"Approval" as const:"Assignment" as const;
  const next = macDesktop ? nextStep(attention.filter(i=>assistance.allowed(i.run?.taskId??i.id,topic(i))),extra.filter(i=>assistance.allowed(i.kind,"Review")),assistance.allowed("workers","Worker")?alerts:[]) : null;
  const hintKey=next?.item?.run?.taskId??next?.item?.id??next?.extra?.kind??"workers";
  const hintKind=next?.item?topic(next.item):next?.extra?"Review":"Worker";
  const personal = usePersonalHints(assistance, {
    limit: next ? 2 : 3,
    exclude: attention.map(i => i.run?.taskId ?? i.id),
    skipLearning: next?.extra?.kind === "improvements",
  });
  const recommendation = next ? [next.action,next.title,next.item?.recovery ? "Review the last recorded step in Orbit." : next.reason].join(". ") : "";
  const follow = async () => {
    if (!next) {
      if (lowSpace) setPopup("Briefing");
      else if (personal.items[0]) return personal.follow(personal.items[0]);
      return warning || "No suggested action right now.";
    }
    if (next.item) await openDecision(next.item);
    else if (next.extra) await openExtra(next.extra.kind);
    else await navigate({to:"/orbit/fleet",hash:"processes"});
    assistance.record(hintKey,hintKind,"Opened");
    return next.title;
  };
  useVoiceActions(macDesktop ? [
    {phrases:["check storage","how much disk space is left"],run:()=>warning || capacity},
    {phrases:["what should I do next","read next action"],run:()=> recommendation || warning || personal.items[0]?.title || "No suggested action right now."},
    {phrases:["open next action","review next action"],run:follow}
  ] : []);
  const related = macDesktop && inbox ? attention.filter(item=>item.target&&item.target.environmentId!==inbox.environmentId).length : otherRequests(inbox?.reviewTasks??inbox?.tasks ?? [], needsYou, attention);
  const baseCount = inbox?.status === "ready" ? inbox.counts.attention : stats.needsYou;
  const breakdown = [
    inbox && inbox.status !== "ready" ? "Inbox " + (inbox.status === "loading" ? "loading" : "unavailable") : baseCount+" inbox "+(baseCount===1?"item":"items"),
    related ? related+" other chat or recovery requests" : "",
    ...extra.map(row => row.title),
    alerts.length ? alerts.length+" worker alerts" : "",
    lowSpace ? "Low storage" : "",
  ].filter(Boolean).join(" · ");
  const upcoming = (inbox?.scheduled ?? []).filter(t=>t.enabled && !t.blockedByPolicy && t.nextRunAt && Date.parse(t.nextRunAt)>Date.now())
    .toSorted((a,b)=>Date.parse(a.nextRunAt!)-Date.parse(b.nextRunAt!)).slice(0,3);
  const open = macDesktop ? baseCount + related + extra.reduce((n,x)=>n+x.count,0)+Number(lowSpace)+alerts.length :
    Number(lowSpace) + alerts.length +
    Math.max(stats.needsYou, needsYou.length) +
    attention.length -
    needsYou.length +
    extra.reduce((count, row) => count + row.count, 0);
  // The Mac top bar already counts the Inbox, so Home there shows only what the Inbox leaves out.
  const shown = macDesktop ? open - baseCount - Number(lowSpace) : open;
  useDecisionVoice(attention, extra);
  const [popup, setPopup] = useState<"What needs you" | "Briefing" | null>(null);
  useEffect(() => {
    if (macDesktop && hash?.startsWith("personal-briefing-")) setPopup("Briefing");
  }, [hash]);
  const details = brief.lines.filter((line) => /^(Automations:|Memory:|The scheduler)/.test(line))
    .map(line=>macDesktop && line.startsWith("Memory:") ? line.replace("Memory:", "Kept records (excludes orb research):") : line);
  const summary = [
    macDesktop ? breakdown : open
      ? `${open} ${open === 1 ? "item needs" : "items need"} your attention.`
      : "Nothing needs your attention.",
    `${stats.tasks.running} ${stats.tasks.running === 1 ? "task" : "tasks"} running, ${stats.tasks.queued} queued, ${stats.tasks.doneToday} completed in the past 24 hours.`,
    ...(warning ? [warning] : []),
    ...(next ? [recommendation] : []),
    ...personal.items.map((h,i)=>["Suggestion "+(i+1),h.topic,h.projectTitle,h.title,h.progress? h.progress.done+" of "+h.progress.total+" done":""].filter(Boolean).join(". ")) ,
    ...details,
    ...(alerts.length
      ? [alerts.length + " worker alerts on the primary machine.", ...alerts.slice(0, 3)]
      : []),
    ...[...extra, ...attention]
      .slice(0, 3)
      .map(
        (row, index) =>
          "Decision " +
          (index + 1) +
          ". " +
          ("group" in row && row.group ? row.group + ". " : "") +
          row.title,
      ),
  ].join(" ");
  useVoiceActions([
    {
      phrases: [
        "read my briefing",
        "give me a briefing",
        "plan my day",
        "show today's plan",
        "show briefing",
        "show my day",
        "open your day",
      ],
      run: () => {
        setPopup("Briefing");
        return summary;
      },
    },
    {
      phrases: ["what needs me", "show approvals", "show my approvals"],
      run: () => {
        setPopup("What needs you");
        return summary;
      },
    },
  ]);
  const [expanded, setExpanded] = useState(false);
  const limit = expanded ? Infinity : 3;
  const totalRows = attention.length + extra.length + alerts.length;
  const remaining = Math.max(0, limit - alerts.length);
  const visibleExtra = extra.slice(0, remaining);
  const visibleItems = attention.slice(0, remaining - visibleExtra.length);
  useVoiceActions(
    totalRows > 3
      ? [
          {
            phrases: [expanded ? "collapse decisions" : "show all decisions"],
            run: () => {
              setPopup("What needs you");
              setExpanded(!expanded);
              return expanded ? "Showing three decisions" : "Showing all decisions";
            },
          },
        ]
      : [],
  );
  useVoiceActions(
    popup
      ? [
          {
            phrases: ["close briefing", "close overview", "close decisions", "close day summary"],
            run: () => {
              setPopup(null);
              return "Home";
            },
          },
        ]
      : [],
  );
  const review = (
    <section aria-label="Needs you" className="flex flex-col gap-4">
      {macDesktop && <div className="flex flex-wrap items-center justify-between gap-2 text-sm"><span>{breakdown}</span>
      <Link to="/orbit/work" search={{tab:"inbox"}} className="underline">Open Inbox</Link></div>}
      {lowSpace && <p className="text-sm text-[var(--orbit-warn)]">{warning}</p>}
      {alerts.length > 0 && (
        <Card className="flex flex-col gap-1 text-sm">
          <Link to="/orbit/fleet" hash="internal-workers" className="font-medium underline">
            Worker alerts · Primary machine
          </Link>
          {alerts.slice(0, limit).map((alert) => (
            <p key={alert}>{alert}</p>
          ))}
        </Card>
      )}
      {inbox?.operationAlerts?.map(row=><OperationLink key={row.id} row={row}/>)}
      {attention.length + extra.length === 0 ? (
        alerts.length || lowSpace || inbox?.operationAlerts?.length ? null : (
          <EmptyState
            title="Nothing needs you"
            description="New approvals and failures show here."
          />
        )
      ) : alerts.length >= limit ? null : (
        <Card className="flex flex-col gap-3">
          <NeedsYouList items={visibleItems} extra={visibleExtra} runs={runs} />
          {!macDesktop && stats.needsYou > needsYou.length ? (
            <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
              <Link to="/orbit/work" search={{ tab: "inbox" }} className="underline">
                Open inbox · {stats.needsYou} items
              </Link>
            </p>
          ) : null}
        </Card>
      )}
      {totalRows > 3 && (
        <button
          className="self-start text-sm font-medium text-primary"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show less" : "Show all " + totalRows}
        </button>
      )}
    </section>
  );
  const chart = (
    <Section
      title="Git activity"
      icon={<GitBranchIcon aria-hidden className="size-4 shrink-0 text-[var(--orbit-live)]" />}
    >
      <GitBlock git={git} />
    </Section>
  );

  const gitActivity = macDesktop ? (
    <div className="grid items-start gap-5 lg:grid-cols-[1.5fr_1fr]">
      <div className="min-w-0">{chart}</div>
      <Section title="Upcoming" action={<Link className="text-xs underline" to="/orbit/automations" search={{tab:"schedules"}}>Calendar</Link>}>
        <Card className="divide-y py-1">
          {upcoming.map(t=><Link key={t.id} to="/orbit/automations" search={{tab:"schedules"}} className="flex items-center justify-between gap-3 py-3 text-sm">
            <span className="truncate">{t.title}</span><time className="shrink-0 text-xs tabular-nums text-muted-foreground">{new Date(t.nextRunAt!).toLocaleString(undefined,{weekday:"short",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"})}</time>
          </Link>)}
          {!upcoming.length && <p className="py-3 text-sm text-muted-foreground">No upcoming timers reported</p>}
        </Card>
      </Section>
    </div>
  ) : chart;
  const [scope,setScope]=useState("");
  const project=projects.find(p=>p.environmentId===primary&&p.id===scope&&runs.some(r=>r.projectId===p.id));
  const studio = useHomeStudio(stats.tasks, gitActivity, workerHealth,project?JSON.stringify([primary,project.id]):"",project?.title??"");
  const controls = (
      <div className="flex flex-wrap items-center gap-2" data-testid="needs-you-block">
        {(!macDesktop || shown > 0) && <Button
          size="orbit"
          variant="outline"
          aria-haspopup="dialog"
          onClick={() => setPopup("What needs you")}
        >
          <Bell aria-hidden />
          <span className="needs-label">{macDesktop ? "Other requests" : "What needs you"}</span>
          <span
            data-testid="needs-you-count"
            className={shown ? "text-[var(--orbit-warn)]" : "text-muted-foreground"}
          >
            {shown ? `${shown} open` : "All clear"}
          </span>
        </Button>}
        {studio.button}
        <Button
          size="orbit"
          className="ml-auto"
          aria-haspopup="dialog"
          onClick={() => setPopup("Briefing")}
        >
          <AudioLines aria-hidden />
          Briefing
        </Button>
      </div>
  );
  return (
    <>
      {toolbarHost ? createPortal(controls, toolbarHost) : controls}
      {lowSpace && (
        <aside role="status" className="flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-(--surface-radius) border border-(--surface-border) bg-muted/30 px-3 py-2 text-xs">
          <strong className="text-[var(--orbit-warn)]">Low storage</strong>
          <span className="text-muted-foreground">{warning}</span>
        </aside>
      )}
      {popup && (
        <Modal title={popup} onClose={() => setPopup(null)}>
          <span hidden data-review-commands="home" />
          {popup === "What needs you" ? (
            review
          ) : (
            <div className="flex flex-col gap-4 text-sm">
              <div className="flex flex-wrap gap-2">
                <strong>Today’s tasks</strong>
                <BriefingButton summary={summary} />
              </div>
              <p>
                {stats.tasks.running} running · {stats.tasks.queued} queued ·{" "}
                {stats.tasks.doneToday} completed in the last 24 hours · {open}{" "}
                {open === 1 ? "needs" : "need"} attention
              </p>
              {lowSpace && <p className="text-xs text-[var(--orbit-warn)]">{warning}</p>}
              {next && (
                <section aria-label="Suggested next action" className="flex flex-wrap items-center gap-3 rounded-(--surface-radius) border border-(--surface-border) bg-muted/30 p-3">
                  <div className="min-w-0 flex-1 basis-52">
                    <h3 className="text-xs font-medium text-[var(--orbit-live)]">Suggested next action</h3>
                    <p className="mt-1 text-sm font-medium [overflow-wrap:anywhere]">{next.title}</p>
                    <p className="mt-1 line-clamp-3 text-xs leading-relaxed text-muted-foreground">{next.reason}</p>
                  </div>
                  <SuggestionControls state={assistance} id={hintKey} topic={hintKind} follow={follow} why={next.item?.recovery?"An interrupted assignment needs a receipt check before it can continue.":next.item?.approval?"Work is waiting on your decision.":next.extra?"An item is waiting for your review.":"This is the highest-priority unresolved item in the current overview."}/>
                </section>
              )}
              {personal.data && <strong className="text-sm">Today’s plan</strong>}
              {macDesktop&&<PlanOverview personal={personal}/>}
              <PersonalSuggestions personal={personal}/>
              {macDesktop&&<AssistancePreferences state={assistance}/>}
              <DailyTasks />
              {details.length > 0 && (
                <div className="space-y-1 text-muted-foreground">
                  {details.map((line) => (
                    <p key={line}>{line}</p>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap gap-3">
                <Button size="orbit" variant="outline" onClick={() => setPopup("What needs you")}>
                  Review decisions
                </Button>
                {!macDesktop && <Link className="self-center underline" to="/orbit/work" search={{ tab: "board" }}>
                  Open board
                </Link>}
              </div>
            </div>
          )}
        </Modal>
      )}
      <MachineActivity>{(source) => <ActiveRunsSection scope={project?.id??""} setScope={setScope}
        onboarding={firstChat && !!getStarted}
        runs={runs}
        goals={goals}
        projects={projects}
        action={
          <div className="flex flex-wrap items-center justify-end gap-3">
            {source}
            <Link
              {...(macDesktop
                ? linkOptions({ to: "/orbit/fleet", hash: "history" })
                : linkOptions({ to: "/orbit/work", search: { tab: "runs" } }))}
              className="rounded-sm text-xs font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
            >
              Run history
            </Link>
            <Link
              to="/orbit/fleet"
              className="rounded-sm text-xs font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
            >
              Open Activity
            </Link>
          </div>
        }
      />}
      </MachineActivity>
      {firstChat && getStarted}
      {studio.content}
      {studio.dialog}
      {notices.length > 0 && (
        <Section title="Notices">
          <Card>
            <NoticeList notices={notices} onDismiss={(id) => api.dashboard.dismissNotice(id)} />
          </Card>
        </Section>
      )}
      {!firstChat && getStarted}
      {getStartedRestore}
    </>
  );
}

const loadTasks = (api: OrbitApi) => api.tasks.list();

function DailyTasks() {
  const tasks = useOrbitQuery(["tasks"], loadTasks);
  const [expanded,setExpanded] = useState(false);
  const limit = macDesktop && !expanded ? 5 : Infinity;
  const today = new Date().toDateString();
  return (
    <QueryView query={tasks} what="today’s tasks">
      {(rows) => {
        const updated = rows
          .filter((task) => new Date(task.updatedAt).toDateString() === today)
          .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
        return (
          <section>
            <h3 className="font-medium">Updated today · {updated.length}</h3>
            {updated.length ? (
              <ul className="divide-y">
                {updated.slice(0,limit).map((task) => (
                  <li key={task.id} className="flex items-baseline justify-between gap-3 py-2">
                    <Link className="min-w-0 truncate hover:underline" title={task.title} to="/orbit/work" search={{tab:"board"}} hash={task.id}>{task.title}</Link>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {task.state === "needs-you" ? (isChatTask(task) ? "Chat" : "Needs your approval") : task.state}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground">No task updates yet today.</p>
            )}
            {macDesktop && updated.length>5 && <Button size="orbit" variant="ghost" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
              {expanded?"Show fewer tasks":"Show all "+updated.length+" tasks"}
            </Button>}
          </section>
        );
      }}
    </QueryView>
  );
}

export function DashboardPage() {
  const hash = useRouterState({ select: state => state.location.hash });
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null);
  const api = useOrbitApi();
  const home = useOrbitQuery(HOME_AREAS, loadHome);
  const git = useHomeGit();
  const environmentId = usePrimaryEnvironmentId();
  const workers = useWorkerSnapshot(environmentId);
  // Historical plugin receipts remain in Activity. They cannot be resumed as live workers.
  const available=workers.failed ? null : workers.rows?.filter(worker =>
    !macDesktop || worker.running || !worker.id.startsWith("previous-plugin-")) ?? null;
  const health=[
    {label:"Working",count:available?.filter(w=>w.running&&!w.paused&&w.mode!=="listener"&&(w.mode!=="process"||!!w.progress&&w.progress.value<pluginProgress.waiting)).length},
    {label:"Listeners",count:available?.filter(w=>w.running&&w.mode==="listener").length},
    {label:"Paused",count:available?.filter(w=>w.paused).length},
    {label:"Alerts",count:available?workerAlerts(available.filter(w=>!w.paused)).length:undefined}
  ];
  const lastSeen=workers.lastContact?new Date(workers.lastContact).toLocaleTimeString():"";
  const healthSummary=available?"Primary machine. "+available.length+" workers. "+health.map(h=>h.label+" "+h.count).join(". ")+". Updated "+lastSeen:"Worker status unavailable.";
  const workerHealth=<section className="space-y-3 rounded-(--surface-radius) border bg-muted/20 p-(--box-padding)" aria-label="Worker health">
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm"><strong>Worker health</strong>
      <Link to="/orbit/fleet" hash="processes" className="underline underline-offset-4">Find a process</Link></div>
    <p className="text-xs text-muted-foreground">{available?available.length+" workers · Primary machine · "+lastSeen:"Worker status unavailable"}</p>
    {available&&<dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">{health.map(h=><div key={h.label} className="space-y-1">
      <dt className="text-xs text-muted-foreground">{h.label}</dt>
      <dd className="text-lg font-medium tabular-nums">{h.count}</dd>
      <div className="h-1 overflow-hidden rounded-full bg-muted"><div className="h-full bg-current" style={{width:(h.count??0)*100/Math.max(available.length,1)+"%"}}/></div>
    </div>)}</dl>}
  </section>;
  const alerts = workers.failed ? ["Worker status unavailable. Check Activity."] : workerAlerts(available);
  useVoiceActions([
    {
      phrases:["read worker health","read process health"],run:()=>healthSummary
    },
    {
      phrases: ["read worker alerts"],
      run: () =>
        !workers.rows ? "Worker status unavailable." : alerts.join(". ") || "No worker alerts.",
    },
  ]);
  const runQuery = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.taskRuns({ environmentId, input: {} }),
  );
  const runs = runQuery.data?.runs ?? NO_RUNS;
  const threads = useThreadShells();
  const projects = useProjects();
  const { goals } = useGoals();
  const inbox = useInbox();
  const {counts} = inbox;
  const extra = extraAttention({...counts, improvements:macDesktop ? counts.improvements : 0}).filter((row) => row.kind !== "goals");
  const decisionIds=new Set(inbox.decisions.pending.flatMap(row=>[
    row.thread,row.task?.id,row.goal?.goalTaskId,...(row.goal?.portions.flatMap(p=>[p.assignmentId,p.startedTaskId])??[])
  ].filter((key):key is string=>!!key)));
  const getStarted = useGetStarted(home.status === "ready" ? home.data.stats : null);

  return (
    <OrbitPage toolbar={<div ref={setToolbarHost} />} title={meta.label} description={meta.description} pageId={meta.id} width="wide">
      {inbox.status === "ready" && <HomeHero inbox={inbox} projects={projects} threads={threads} doneToday={home.data?.stats.tasks.doneToday ?? 0} />}
      <QueryView query={home} what="the dashboard">
        {(data) => (
          <HomeView
            hash={hash}
            inbox={inbox}
            toolbarHost={toolbarHost}
            alerts={alerts}
            workerHealth={workerHealth}
            data={data}
            git={git}
            api={api}
            extra={extra}
            goals={goals}
            projects={projects}
            runs={runs}
            attention={groupAttention(
              macDesktop ? includeRecovery(homeAttention(data.needsYou, environmentId, runs, threads, goals),goals,runs,environmentId)
                .filter(row=>row.target&&row.target.environmentId!==environmentId||decisionIds.has(row.boardTaskId??row.id)||!!row.target&&decisionIds.has(row.target.threadId))
                : homeAttention(data.needsYou, environmentId, runs, threads, goals),
              threads,
              projects,
              goals,
              environmentId,
            )}
            firstChat={getStarted.firstChat}
            getStarted={
              getStarted.show ? (
                <GetStartedCard
                  items={getStarted.items}
                  environmentId={getStarted.targetEnvironmentId}
                  startChat={getStarted.startChat}
                  onHide={getStarted.hide}
                />
              ) : null
            }
            getStartedRestore={
              getStarted.restorable ? <GetStartedRestore onRestore={getStarted.restore} /> : null
            }
          />
        )}
      </QueryView>
    </OrbitPage>
  );
}
