import type { EnvironmentId } from "@orbit/contracts";
import { ArrowUpRight, ChevronRight, ChevronUp, Compass, NotebookPen, Pencil, Settings, Users, X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import { Switch } from "../../components/ui/switch";
import { useClientSettings } from "../../hooks/useSettings";
import { formatDayAwareTimestamp, formatRelativeTimeLabel } from "../../timestampFormat";
import { ErrorLine, TextArea, TextInput } from "../helpers/controls";
import { BotFace } from "./BotFace";
import { leave } from "./botMotion";
import { showBotView, useBotView } from "./botView";
import { Guide } from "./Guide";
import { Count, JobBar } from "./JobBar";
import { JobRating } from "./JobRating";
import { ProjectNotes } from "./ProjectNotes";
import { PartProof, ProofPictures } from "./Proof";
import { lacksProof } from "./proofModel";
import { Segments } from "./Segments";
import { openTeam } from "./openTeam";
import { allJobs, botRequest, counted, jobState, jobTone, jobWord, partProof, partState, partWord, stoppedPart, useOpenThread, type Bot, type BotJob, type BotSettings } from "./useBots";
import "./bots.css";

/** Older jobs stay in the project notes. */
const JOBS_SHOWN = 10;
const FIRST_MORNING = "08:00";

/** Moves between the parts of the window. It stands in the header of each chat with the bot. */
export function BotTabs({ thread }: { readonly thread: string }) {
  const { view } = useBotView(thread);
  return (
    <button type="button" aria-label="Bot" title="Bot: jobs, notes, setup" aria-current={view !== "talk" ? "page" : undefined}
      className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
      onClick={() => showBotView(thread, view === "talk" ? "jobs" : "talk")}><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M17.5 8.5a5.5 5.5 0 1 0 .8 3.8" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /><circle cx="18.2" cy="12.6" r="1.7" fill="#34c759" /></svg></button>
  );
}

/** Jobs for workers and jobs that the bot does itself, in one list. */
const jobList = (bot: Bot) => allJobs({ ...bot, jobs: bot.jobs.slice(0, JOBS_SHOWN) });
const isSmall = (bot: Bot, job: BotJob) => bot.small.includes(job);

/** The job that the Jobs view shows: the picked one, the one of this chat, or the newest one. */
export const shownJob = (bot: Bot, thread: string, picked: string | null): BotJob | undefined => {
  const jobs = jobList(bot);
  return jobs.find((job) => job.id === picked) ?? jobs.find((job) => job.thread === thread) ?? jobs[0];
};

const listLine = (bot: Bot, job: BotJob): string => {
  if (isSmall(bot, job)) return job.open ? jobWord(job) : "Done by the bot";
  const running = job.parts.filter((part) => part.state === "running");
  const state = jobState(job);
  if (state === "failed") return `${stoppedPart(job)!.name} stopped`;
  if (state === "working" && running.length === 1) return `${running[0]!.name} works on it`;
  return jobWord(job);
};

export function Jobs({ bot, thread, environmentId }: { readonly bot: Bot; readonly thread: string; readonly environmentId: EnvironmentId }) {
  const { job: picked } = useBotView(thread);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const open = useOpenThread(environmentId);
  const job = shownJob(bot, thread, picked);
  if (!job) return <div className="bot-page"><h2>Jobs</h2><p>No jobs yet. Say what you want in Talk. Each job then shows here with its parts and its proof.</p></div>;
  const state = jobState(job);
  const finished = job.parts.filter((part) => part.state === "completed").length;
  const unproved = job.parts.filter((part) => lacksProof(partProof(part))).length;
  const stopped = stoppedPart(job);
  return (
    <div className="bot-jobs">
      <ul aria-label="Jobs">{jobList(bot).map((row) => (
        <li key={row.id}><button type="button" aria-current={row === job || undefined} onClick={() => showBotView(thread, "jobs", row.id)}>
          <b>{row.title}</b><small data-state={jobTone(row)}>{listLine(bot, row)}</small>
        </button></li>
      ))}</ul>
      <article>
        <header>
          <div>
            <h2>{job.title}</h2>
            {isSmall(bot, job) ? <p>{state === "waiting" ? "The brief is ready. Press Build in its chat to start." : state === "working" ? `${bot.name} works on this itself.` : `${bot.name} did this itself, ${formatDayAwareTimestamp(job.updated, timestampFormat)}.`}</p> : <><p>{jobWord(job)}, {formatDayAwareTimestamp(job.updated, timestampFormat)}. {state === "idle" && job.status !== "stopped"
              ? `${counted(job.parts.length, "part")}${unproved ? `, ${unproved} without proof` : job.parts.every((part) => part.proved) ? ", all with proof" : ""}.`
              : `${finished} of ${job.parts.length} parts done.`}</p>
            <JobBar parts={job.parts} /></>}
          </div>
          <JobRating bot={bot} job={job} environmentId={environmentId} />
          {stopped && <Button size="orbit" variant="outline" onClick={() => open(stopped.thread ?? job.thread, "Try this part again.")}>Try again</Button>}
          {job.thread !== thread && <Button size="orbit" variant={state === "waiting" ? "default" : "outline"} onClick={() => open(job.thread)}>{state === "waiting" ? "See plan" : "Open its chat"}</Button>}
        </header>
        {job.parts.map((part, index) => part.state === "completed" && part.proved?.pictures && (
          <ProofPictures key={index} environmentId={environmentId} title={part.title} pictures={part.proved.pictures} />
        ))}
        <ul aria-label="Parts">{job.parts.map((part, index) => (
          <li key={index}>
            <button type="button" disabled={!part.thread} onClick={() => open(part.thread!)} title={part.thread ? `Open the work of ${part.name}` : undefined}>
              <b>{part.title}</b><span>{part.name}</span><em data-state={partState(part)}>{partWord(part)}</em>{part.thread ? <ArrowUpRight aria-hidden size={14} /> : <i />}
            </button>
            <PartProof environmentId={environmentId} part={partProof(part)} isTextOnly />
          </li>
        ))}</ul>
      </article>
    </div>
  );
}

export function Notes({ bot, environmentId }: { readonly bot: Bot; readonly environmentId: EnvironmentId }) {
  return (
    <div className="bot-page">
      <Guide bot={bot} />
      <ProjectNotes bot={bot} environmentId={environmentId} />
    </div>
  );
}

function Choice({ title, detail, checked, onChange }: { readonly title: string; readonly detail?: string; readonly checked: boolean; readonly onChange: (checked: boolean) => void }) {
  return <label><span><b>{title}</b>{detail && <small>{detail}</small>}</span><Switch checked={checked} onCheckedChange={onChange} /></label>;
}

const Group = ({ title, children }: { readonly title: string; readonly children: ReactNode }) => (
  <section aria-label={title}><h3>{title}</h3><div>{children}</div></section>
);

/** The name, the rules and what may wake the bot. Each switch saves at once. */
export function Setup({ bot }: { readonly bot: Bot }) {
  const { wake } = bot;
  const [renaming, setRenaming] = useState(false);
  const cancelled = useRef(false);
  const [rules, setRules] = useState(bot.rules);
  const [error, setError] = useState("");
  const save = (fields: BotSettings) => {
    setError("");
    botRequest({ action: "save", project: bot.project, ...fields }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Not saved."));
  };
  const rename = (name: string) => {
    setRenaming(false);
    // An empty name gives the bot its default name again.
    if (!cancelled.current && name.trim() !== bot.name) save({ name: name.trim() });
    cancelled.current = false;
  };
  const isAwake = wake.pulls || wake.issues || wake.morning !== "";
  return (
    <div className="bot-page bot-setup">
      <h2>Setup</h2>
      {error && <ErrorLine>{error}</ErrorLine>}
      <Group title="Name">
        <div className="bot-name">
          {renaming ? (
            <TextInput aria-label="Name of the bot" defaultValue={bot.name} maxLength={60} autoFocus placeholder={`${bot.projectName} bot`}
              onFocus={(event) => event.target.select()}
              onBlur={(event) => rename(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
                event.preventDefault();
                event.stopPropagation();
                cancelled.current = event.key === "Escape";
                event.currentTarget.blur();
              }} />
          ) : (
            <>
              <span><b>{bot.name}</b><small>The folder {bot.projectName} keeps its own name.</small></span>
              <Button size="orbit" variant="outline" onClick={() => setRenaming(true)}><Pencil aria-hidden />Rename</Button>
            </>
          )}
        </div>
      </Group>
      <Group title="Rules">
        <form onSubmit={(event) => { event.preventDefault(); save({ rules: rules.trim() }); }}>
          <TextArea aria-label="Rules" value={rules} rows={3} maxLength={4000} placeholder="For example: Always let a second worker check the code." onChange={(event) => setRules(event.target.value)} />
          <small>The bot reads these at the start of each chat.</small>
          {rules.trim() !== bot.rules && <Button size="orbit" type="submit">Save rules</Button>}
        </form>
      </Group>
      <Group title="Work">
        <Choice title="Ask me before every plan" detail="When this is off, safe plans start by themselves. Risky plans always wait for you." checked={bot.ask} onChange={(ask) => save({ ask })} />
        <Choice title="Try stopped parts again" detail="Up to 3 times, and only if the part did no work yet. Each try uses tokens." checked={bot.retry} onChange={(retry) => save({ retry })} />
      </Group>
      <Group title="Wake up by itself">
        <Choice title="When my pull request needs me" detail="A check fails, or someone comments." checked={wake.pulls} onChange={(pulls) => save({ pulls })} />
        <Choice title="When someone opens an issue" detail="New issues on GitHub." checked={wake.issues} onChange={(issues) => save({ issues })} />
        <Choice title="Every morning" detail="Only if work stands still, a plan waits or a check failed." checked={wake.morning !== ""} onChange={(on) => save({ morning: on ? FIRST_MORNING : "" })} />
        {wake.morning !== "" && (
          <label><span><small>Time of the morning check</small></span>
            <TextInput key={wake.morning} type="time" className="bot-time" aria-label="Time of the morning check" defaultValue={wake.morning}
              onBlur={(event) => { if (event.target.value && event.target.value !== wake.morning) save({ morning: event.target.value }); }} /></label>
        )}
        {isAwake && wake.problem !== "" && <ErrorLine>{wake.problem}</ErrorLine>}
        <small>At most {wake.perDay} times a day, while Orbit is open. The bot only reports or suggests a plan.
          {isAwake && wake.problem === "" && ` Used today: ${wake.today}. ${wake.looked === null ? "Orbit has not looked yet." : `Last look ${formatRelativeTimeLabel(new Date(wake.looked).toISOString())}.`}`}</small>
      </Group>
    </div>
  );
}

const VIEWS = [{ key: "jobs", label: "Jobs" }, { key: "notes", label: "Notes" }, { key: "setup", label: "Setup" }] as const;

/** Jobs, Notes and Setup, in a panel over the chat. */
function BotPanel({ bot, thread, environmentId, view }: { readonly bot: Bot; readonly thread: string; readonly environmentId: EnvironmentId; readonly view: (typeof VIEWS)[number]["key"] }) {
  const panel = useRef<HTMLDivElement>(null);
  const close = async () => {
    await leave(panel.current, "translateY(6px) scale(.98)");
    showBotView(thread, "talk");
  };
  return (
    <div ref={panel} className="bot-window" data-bot-view={view}>
      <header>
        <BotFace bot={bot} size={26} />
        <b>{bot.name}</b>
        <Segments isPages label="Bot" value={view} items={VIEWS} onChange={(key) => showBotView(thread, key)} />
        <button type="button" aria-label="Team of this project" title="Choose the bots of this project" onClick={() => openTeam(bot.project)}><Users aria-hidden size={16} /></button>
        <button type="button" aria-label="Close" title="Back to the chat" onClick={() => void close()}><X aria-hidden size={16} /></button>
      </header>
      {view === "jobs" ? <Jobs bot={bot} thread={thread} environmentId={environmentId} />
        : view === "notes" ? <Notes bot={bot} environmentId={environmentId} />
        : <Setup key={bot.project} bot={bot} />}
    </div>
  );
}

const READINGS = [{ key: "guide", label: "Guide" }, { key: "notes", label: "Notes" }] as const;
type Reading = (typeof READINGS)[number]["key"];

const guideLine = (bot: Bot): string => {
  const waiting = bot.guide.filter((line) => line.waiting).length;
  if (waiting > 0) return `${counted(waiting, "suggestion")} for you to check`;
  return bot.guide.length > 0 ? `${counted(bot.guide.length, "line")} the bot follows` : "Nothing decided yet";
};

/** The summary of the bot above the message box, and its panel. Talk is the chat itself. */
export function BotWindow({ bot, thread, environmentId }: { readonly bot: Bot; readonly thread: string; readonly environmentId: EnvironmentId }) {
  const { view } = useBotView(thread);
  const [setupOpen, setSetupOpen] = useState(false);
  const [reading, setReading] = useState<Reading | null>(null);
  // The chat shows open work and decisions itself, so the summary is closed then and the message box stays in view. The owner can always open it.
  const [choice, setHomeOpen] = useState<boolean | null>(null);
  const homeOpen = choice ?? (!allJobs(bot).some((job) => job.open) && !bot.guide.some((line) => line.waiting));
  const jobs = allJobs(bot);
  const openJobs = jobs.filter((job) => job.open);
  const waiting = jobs.filter((job) => jobState(job) === "waiting").length;
  const working = jobs.filter((job) => jobState(job) === "working").length;
  const stopped = jobs.filter((job) => jobState(job) === "failed").length;
  return <>
    <div className="bot-home">
      {homeOpen ? <section aria-label="Bot home">
        <header>
          <BotFace bot={bot} size={36} />
          <div>
            <b>{bot.name}</b> <span>· {bot.projectName}</span>
            {bot.rules && <p>{bot.rules}</p>}
          </div>
          <button type="button" aria-label="Team of this project" title="Choose the bots of this project" onClick={() => openTeam(bot.project)}><Users aria-hidden size={17} /></button>
          <button type="button" aria-label="Bot setup" title="Bot setup" onClick={() => setSetupOpen(true)}><Settings aria-hidden size={17} /></button>
          <button type="button" aria-label="Hide bot summary while talking" title="Hide bot summary while talking" onClick={() => setHomeOpen(false)}><ChevronUp aria-hidden size={17} /></button>
        </header>
        <div className="bot-counts">
          {([["Open jobs", openJobs.length], ["Working", working], ["Plan ready", waiting], ["Stopped", stopped]] as const).map(([label, value]) => (
            <button key={label} type="button" data-zero={value === 0 || undefined} onClick={() => showBotView(thread, "jobs")}><Count value={value} /><small>{label}</small></button>
          ))}
        </div>
        {jobs.length > 0 && (
          <ul>{jobs.slice(0, 3).map((job) => (
            <li key={job.id}><button type="button" onClick={() => showBotView(thread, "jobs", job.id)}>
              <span>{job.title}</span><JobBar parts={job.parts} /><small data-state={jobTone(job)}>{listLine(bot, job)}</small>
            </button></li>
          ))}</ul>
        )}
        <div className="bot-doors">
          <button type="button" onClick={() => setReading("guide")}>
            <Compass aria-hidden /><span><b>Guide</b><small>{guideLine(bot)}</small></span><ChevronRight aria-hidden />
          </button>
          <button type="button" onClick={() => setReading("notes")}>
            <NotebookPen aria-hidden /><span><b>Notes</b><small>Finished jobs and decisions</small></span><ChevronRight aria-hidden />
          </button>
        </div>
      </section> : (
        <button type="button" className="bot-pill" onClick={() => setHomeOpen(true)}><BotFace bot={bot} size={16} />{bot.name} · {openJobs.length} open {openJobs.length === 1 ? "job" : "jobs"} · show summary</button>
      )}
      <Dialog open={setupOpen} onOpenChange={setSetupOpen}>
        <DialogPopup className="bot-sheet max-w-3xl">
          <DialogTitle className="sr-only">Setup of {bot.name}</DialogTitle>
          <div className="bot-sheet-body"><Setup key={bot.project} bot={bot} /></div>
        </DialogPopup>
      </Dialog>
      <Dialog open={reading !== null} onOpenChange={(open) => { if (!open) setReading(null); }}>
        <DialogPopup className="bot-sheet max-w-4xl sm:min-h-[min(40rem,84dvh)]">
          <header>
            <BotFace bot={bot} size={24} />
            <DialogTitle className="text-sm font-semibold">{bot.projectName}</DialogTitle>
            <Segments isPages label="Guide or notes" value={reading ?? "guide"} items={READINGS} onChange={setReading} />
          </header>
          <div className="bot-sheet-body"><div className="bot-page">
            {reading === "notes" ? <ProjectNotes bot={bot} environmentId={environmentId} /> : <Guide bot={bot} />}
          </div></div>
        </DialogPopup>
      </Dialog>
    </div>
    {view !== "talk" && <BotPanel bot={bot} thread={thread} environmentId={environmentId} view={view} />}
  </>;
}
