import type { EnvironmentId, ProjectId } from "@orbit/contracts";
import { ArrowUpRight, Pencil } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { NOTES_PATH, notesView } from "../../components/chat/ThreadNotesPanel";
import { Button } from "../../components/ui/button";
import { Switch } from "../../components/ui/switch";
import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { formatDayAwareTimestamp, formatRelativeTimeLabel } from "../../timestampFormat";
import { ErrorLine, TextArea, TextInput } from "../helpers/controls";
import { BOT_VIEWS, showBotView, useBotView, type BotView } from "./botView";
import { PartProof, ProofPictures } from "./Proof";
import { lacksProof } from "./proofModel";
import { botRequest, counted, jobState, jobTone, jobWord, partProof, partState, partWord, stoppedPart, useOpenThread, type Bot, type BotJob, type BotSettings } from "./useBots";
import "./bots.css";

/** Older jobs stay in the project notes. */
const JOBS_SHOWN = 10;
const FIRST_MORNING = "08:00";

/** Moves between the parts of the window. It stands in the header of each chat with the bot. */
export function BotTabs({ thread }: { readonly thread: string }) {
  const { view } = useBotView(thread);
  return (
    <nav className="bot-tabs" aria-label="Bot">
      {(Object.keys(BOT_VIEWS) as BotView[]).map((key) => (
        <button key={key} type="button" aria-current={view === key ? "page" : undefined} onClick={() => showBotView(thread, key)}>{BOT_VIEWS[key]}</button>
      ))}
    </nav>
  );
}

/** The job that the Jobs view shows: the picked one, the one of this chat, or the newest one. */
export const shownJob = (bot: Bot, thread: string, picked: string | null): BotJob | undefined => {
  const jobs = bot.jobs.slice(0, JOBS_SHOWN);
  return jobs.find((job) => job.id === picked) ?? jobs.find((job) => job.thread === thread) ?? jobs[0];
};

const listLine = (job: BotJob): string => {
  const running = job.parts.filter((part) => part.state === "running");
  const state = jobState(job);
  if (state === "failed") return `${stoppedPart(job)!.name} stopped`;
  if (state === "working" && running.length === 1) return `${running[0]!.name} works on it`;
  return jobWord(job);
};

function Jobs({ bot, thread, environmentId }: { readonly bot: Bot; readonly thread: string; readonly environmentId: EnvironmentId }) {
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
      <ul aria-label="Jobs">{bot.jobs.slice(0, JOBS_SHOWN).map((row) => (
        <li key={row.id}><button type="button" aria-current={row === job || undefined} onClick={() => showBotView(thread, "jobs", row.id)}>
          <b>{row.title}</b><small data-state={jobTone(row)}>{listLine(row)}</small>
        </button></li>
      ))}</ul>
      <article>
        <header>
          <div>
            <h2>{job.title}</h2>
            <p>{jobWord(job)}, {formatDayAwareTimestamp(job.updated, timestampFormat)}. {state === "idle" && job.status !== "stopped"
              ? `${counted(job.parts.length, "part")}${unproved ? `, ${unproved} without proof` : job.parts.every((part) => part.proved) ? ", all with proof" : ""}.`
              : `${finished} of ${job.parts.length} parts done.`}</p>
          </div>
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

/** Shapes the lines of the notes. It never parses markdown or HTML, so nothing in a note can run or load. */
function NoteLines({ text }: { readonly text: string }) {
  const lines = text.split("\n").filter((line) => line.trim() !== "" && !line.startsWith("# "));
  return (
    <div className="bot-notes">{lines.map((line, index) => {
      if (line.startsWith("## ")) return <h3 key={index}>{line.slice(3)}</h3>;
      return line.startsWith("- ") ? <p key={index} data-item="">{line.slice(2)}</p> : <p key={index}>{line}</p>;
    })}</div>
  );
}

function Notes({ bot, environmentId }: { readonly bot: Bot; readonly environmentId: EnvironmentId }) {
  const query = useEnvironmentQuery(serverEnvironment.projectNotes({ environmentId, input: { projectId: bot.project as ProjectId } }));
  const view = query.data === null ? null : notesView(query.data);
  return (
    <div className="bot-page">
      <h2>Notes</h2>
      <p>Orbit saves finished jobs and decisions here, and every chat with the bot reads them. You can edit <code>{NOTES_PATH}</code> in any editor.</p>
      {view === null ? <p>{query.error === null ? "Loading notes…" : "The notes could not be loaded."}</p>
        : view.kind === "text" ? <NoteLines text={view.text} /> : <p>{view.text}</p>}
      {view?.note && <p>{view.note}</p>}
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
function Setup({ bot }: { readonly bot: Bot }) {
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
        <Choice title="Ask me before work starts" detail="You approve each plan in the chat." checked={bot.ask} onChange={(ask) => save({ ask })} />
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

/** Jobs, Notes and Setup. They cover the messages of the chat. Talk is the chat itself. */
export function BotWindow({ bot, thread, environmentId }: { readonly bot: Bot; readonly thread: string; readonly environmentId: EnvironmentId }) {
  const { view } = useBotView(thread);
  if (view === "talk") return null;
  return (
    <div className="bot-window" data-bot-view={view}>
      {view === "jobs" ? <Jobs bot={bot} thread={thread} environmentId={environmentId} />
        : view === "notes" ? <Notes bot={bot} environmentId={environmentId} />
        : <Setup key={bot.project} bot={bot} />}
    </div>
  );
}
