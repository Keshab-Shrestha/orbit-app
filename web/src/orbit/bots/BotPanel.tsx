import type { EnvironmentId, ProjectId, ThreadId } from "@orbit/contracts";
import { useNavigate } from "@tanstack/react-router";
import { MessageSquarePlus, Pencil } from "lucide-react";
import { useRef, useState } from "react";

import { NOTES_PATH, notesView } from "../../components/chat/ThreadNotesPanel";
import { Button } from "../../components/ui/button";
import { Switch } from "../../components/ui/switch";
import { Craft } from "../../sky/Craft";
import { nameHue } from "../../sky/hues";
import { useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { ErrorLine, Field, TextArea, TextInput } from "../helpers/controls";
import { Modal } from "../helpers/Modal";
import { lacksProof, PartProof, proofWord, type ProofPart } from "./Proof";
import { botLine, botRequest, botState, jobState, useOpenBotChat, type Bot, type BotJob, type BotPart, type BotSettings } from "./useBots";

/** Older jobs stay in the project notes. */
const JOBS_SHOWN = 10;
const JOB_WORDS = { working: "Working", waiting: "Needs your OK", failed: "Stopped", idle: "Done" } as const;
const proofPart = (part: BotPart): ProofPart => ({ ...part, done: part.state === "completed" });
const unproved = (job: BotJob) => job.parts.filter((part) => lacksProof(proofPart(part))).length;
const jobWord = (job: BotJob) => {
  if (job.status === "stopped") return "Stopped by you";
  const state = jobState(job);
  return state === "idle" && unproved(job) ? "No proof" : JOB_WORDS[state];
};
const PART_WORDS = { waiting: "Waiting", queued: "Queued", running: "Working", completed: "Done", needs_attention: "Stopped" } as const;
const partWord = (part: BotPart) => (part.state === "completed" ? proofWord(proofPart(part)) : part.retrying ? "Trying again" : part.state ? PART_WORDS[part.state] : "Not started");

function Notes({ environmentId, projectId }: { readonly environmentId: EnvironmentId; readonly projectId: string }) {
  const query = useEnvironmentQuery(serverEnvironment.projectNotes({ environmentId, input: { projectId: projectId as ProjectId } }));
  if (query.data === null) return <p className="text-xs text-muted-foreground">{query.error === null ? "Loading notes…" : "The notes could not be loaded."}</p>;
  const view = notesView(query.data);
  return view.kind === "text" ? <pre className="bot-notes">{view.text}</pre> : <p className="text-xs text-muted-foreground">{view.text}</p>;
}

const FIRST_MORNING = "08:00";

/** What may wake the bot. Everything is off until the owner turns it on. */
function WakeUps({ bot, onSave }: { readonly bot: Bot; readonly onSave: (fields: BotSettings) => void }) {
  const { wake } = bot;
  const on = wake.pulls || wake.issues || wake.morning !== "";
  return (
    <section aria-label="Wake-ups">
      <h3>Wake-ups</h3>
      <p className="text-xs text-muted-foreground">Orbit looks by itself and wakes the bot only for something new, at most {wake.perDay} times a day. The bot reports or suggests a plan. Work starts after your OK.</p>
      <label><span><b>Your pull requests</b><small>A check fails or someone comments.</small></span>
        <Switch checked={wake.pulls} onCheckedChange={(pulls) => onSave({ pulls })} /></label>
      <label><span><b>New issues</b><small>Someone opens an issue on GitHub.</small></span>
        <Switch checked={wake.issues} onCheckedChange={(issues) => onSave({ issues })} /></label>
      <label><span><b>Morning check</b><small>Stopped work, waiting plans and failed checks.</small></span>
        <Switch checked={wake.morning !== ""} onCheckedChange={(checked) => onSave({ morning: checked ? FIRST_MORNING : "" })} /></label>
      {wake.morning !== "" && (
        <label className="bot-time"><span><small>Time of the morning check</small></span>
          <TextInput key={wake.morning} type="time" aria-label="Time of the morning check" defaultValue={wake.morning}
            onBlur={(event) => { if (event.target.value && event.target.value !== wake.morning) onSave({ morning: event.target.value }); }} /></label>
      )}
      {on && wake.problem !== "" && <ErrorLine>{wake.problem}</ErrorLine>}
      {on && wake.problem === "" && <p className="text-xs text-muted-foreground">
        {wake.looked === null ? "Orbit has not looked yet." : `Last look ${formatRelativeTimeLabel(new Date(wake.looked).toISOString())}.`} {wake.today} of {wake.perDay} wake-ups used today. This works while Orbit is open.</p>}
    </section>
  );
}

/** The settings, the chats, the jobs and the notes of one bot. */
export function BotPanel({ bot, environmentId, onClose }: { readonly bot: Bot; readonly environmentId: EnvironmentId; readonly onClose: () => void }) {
  const navigate = useNavigate();
  const openChat = useOpenBotChat();
  const shells = useThreadShells();
  const [renaming, setRenaming] = useState(false);
  const cancelled = useRef(false);
  const [rules, setRules] = useState(bot.rules);
  const [error, setError] = useState("");
  const save = (fields: BotSettings) => {
    setError("");
    botRequest({ action: "save", project: bot.project, ...fields }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Not saved."));
  };
  const open = (thread: string) => {
    onClose();
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId: thread as ThreadId } });
  };
  const chats = shells.filter((shell) => shell.environmentId === environmentId && bot.chats.includes(shell.id));
  const rename = (name: string) => {
    setRenaming(false);
    // An empty name gives the bot its default name again.
    if (!cancelled.current && name.trim() !== bot.name) save({ name: name.trim() });
    cancelled.current = false;
  };
  return (
    <Modal title="Project bot" variant="drawer" onClose={onClose}>
      <div className="bot-panel">
        <header>
          <Craft kind="station" size={72} name={bot.name} hue={nameHue(bot.projectName)} state={botState(bot)} />
          <div>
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
              <button type="button" className="bot-name" onClick={() => setRenaming(true)} title="Rename the bot. The folder keeps its name.">
                <strong>{bot.name}</strong><Pencil aria-hidden size={13} />
              </button>
            )}
            <small>{botLine(bot)} · Folder: {bot.projectName}</small>
          </div>
          <Button size="orbit" onClick={() => { onClose(); void openChat(bot.project); }}><MessageSquarePlus aria-hidden />New chat</Button>
        </header>
        {error && <ErrorLine>{error}</ErrorLine>}
        <section aria-label="Jobs">
          <h3>Jobs</h3>
          {bot.jobs.length === 0 && <p className="text-xs text-muted-foreground">No jobs yet. Ask the bot for something in a chat.</p>}
          <ul>{bot.jobs.slice(0, JOBS_SHOWN).map((job, position) => (
            <li key={job.id}><button type="button" onClick={() => open(job.thread)}>
              <span><b>{job.title}</b><small>{job.parts.filter((part) => part.state === "completed").length} of {job.parts.length} parts done</small></span>
              <em data-state={jobState(job) === "idle" && unproved(job) ? "waiting" : jobState(job)}>{jobWord(job)}</em>
            </button>
              {job.parts.length > 0 && <details className="bot-parts" open={position === 0}><summary>Parts and proof</summary>{job.parts.map((part, index) => (
                <div key={index}>
                  <button type="button" disabled={!part.thread} onClick={() => open(part.thread!)} title={part.thread ? `Open the work of ${part.name}` : undefined}>
                    <span>{part.title}<small>{part.name}</small></span><em data-missing={lacksProof(proofPart(part)) || undefined}>{partWord(part)}</em>
                  </button>
                  <PartProof environmentId={environmentId} part={proofPart(part)} />
                </div>
              ))}</details>}
            </li>
          ))}</ul>
        </section>
        <section aria-label="Chats">
          <h3>Chats</h3>
          {chats.length === 0 && <p className="text-xs text-muted-foreground">No chats yet. Start as many as you want.</p>}
          <ul>{chats.map((chat) => (
            <li key={chat.id}><button type="button" onClick={() => open(chat.id)}><span><b>{chat.title}</b></span></button></li>
          ))}</ul>
        </section>
        <WakeUps bot={bot} onSave={save} />
        <section aria-label="Settings">
          <h3>Settings</h3>
          <label><span><b>Ask me before work starts</b><small>You approve each plan in the chat.</small></span>
            <Switch checked={bot.ask} onCheckedChange={(ask) => save({ ask })} /></label>
          <label><span><b>Try stopped parts again</b><small>Up to 3 times, and only if the part did no work yet. Each try uses tokens.</small></span>
            <Switch checked={bot.retry} onCheckedChange={(retry) => save({ retry })} /></label>
          <form onSubmit={(event) => { event.preventDefault(); save({ rules: rules.trim() }); }}>
            <Field label="Rules" htmlFor="bot-rules" hint="The bot reads these at the start of each chat.">
              <TextArea id="bot-rules" value={rules} rows={4} maxLength={4000} placeholder="For example: Always let a second worker check the code." onChange={(event) => setRules(event.target.value)} />
            </Field>
            <Button size="orbit" type="submit" variant="outline" disabled={rules.trim() === bot.rules}>Save</Button>
          </form>
        </section>
        <section aria-label="Notes">
          <h3>Project notes</h3>
          <Notes environmentId={environmentId} projectId={bot.project} />
          <p className="text-xs text-muted-foreground">Orbit saves finished jobs and decisions here. Edit <code>{NOTES_PATH}</code> in any editor.</p>
        </section>
      </div>
    </Modal>
  );
}
