import type { EnvironmentId, ProjectId, ThreadId } from "@orbit/contracts";
import { useNavigate } from "@tanstack/react-router";
import { MessageSquarePlus } from "lucide-react";
import { useState } from "react";

import { NOTES_PATH, notesView } from "../../components/chat/ThreadNotesPanel";
import { Button } from "../../components/ui/button";
import { Switch } from "../../components/ui/switch";
import { Craft } from "../../sky/Craft";
import { nameHue } from "../../sky/hues";
import { useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { ErrorLine, Field, TextArea, TextInput } from "../helpers/controls";
import { Modal } from "../helpers/Modal";
import { botLine, botRequest, botState, jobState, useOpenBotChat, type Bot, type BotJob } from "./useBots";

/** Older jobs stay in the project notes. */
const JOBS_SHOWN = 10;
const JOB_WORDS = { working: "Working", waiting: "Needs your OK", failed: "Stopped", idle: "Done" } as const;
const jobWord = (job: BotJob) => (job.status === "stopped" ? "Stopped by you" : JOB_WORDS[jobState(job)]);

function Notes({ environmentId, projectId }: { readonly environmentId: EnvironmentId; readonly projectId: string }) {
  const query = useEnvironmentQuery(serverEnvironment.projectNotes({ environmentId, input: { projectId: projectId as ProjectId } }));
  if (query.data === null) return <p className="text-xs text-muted-foreground">{query.error === null ? "Loading notes…" : "The notes could not be loaded."}</p>;
  const view = notesView(query.data);
  return view.kind === "text" ? <pre className="bot-notes">{view.text}</pre> : <p className="text-xs text-muted-foreground">{view.text}</p>;
}

/** The settings, the chats, the jobs and the notes of one bot. */
export function BotPanel({ bot, environmentId, onClose }: { readonly bot: Bot; readonly environmentId: EnvironmentId; readonly onClose: () => void }) {
  const navigate = useNavigate();
  const openChat = useOpenBotChat();
  const shells = useThreadShells();
  const [name, setName] = useState(bot.name);
  const [rules, setRules] = useState(bot.rules);
  const [error, setError] = useState("");
  const save = (fields: { name?: string; rules?: string; ask?: boolean; retry?: boolean }) => {
    setError("");
    botRequest({ action: "save", project: bot.project, ...fields }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Not saved."));
  };
  const open = (thread: string) => {
    onClose();
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId: thread as ThreadId } });
  };
  const chats = shells.filter((shell) => shell.environmentId === environmentId && bot.chats.includes(shell.id));
  const hasChanges = name.trim() !== bot.name || rules.trim() !== bot.rules;
  return (
    <Modal title={bot.name} variant="drawer" onClose={onClose}>
      <div className="bot-panel">
        <header>
          <Craft kind="station" size={72} name={bot.name} hue={nameHue(bot.projectName)} state={botState(bot)} />
          <p><strong>{botLine(bot)}</strong><small>The only bot of {bot.projectName}. All its chats share the notes and the jobs.</small></p>
          <Button size="orbit" onClick={() => { onClose(); void openChat(bot.project); }}><MessageSquarePlus aria-hidden />New chat</Button>
        </header>
        {error && <ErrorLine>{error}</ErrorLine>}
        <section aria-label="Jobs">
          <h3>Jobs</h3>
          {bot.jobs.length === 0 && <p className="text-xs text-muted-foreground">No jobs yet. Ask the bot for something in a chat.</p>}
          <ul>{bot.jobs.slice(0, JOBS_SHOWN).map((job) => (
            <li key={job.id}><button type="button" onClick={() => open(job.thread)}>
              <span><b>{job.title}</b><small>{job.parts.filter((part) => part.state === "completed").length} of {job.parts.length} parts done</small></span>
              <em data-state={jobState(job)}>{jobWord(job)}</em>
            </button>
              {job.parts.some((part) => part.thread) && <p className="bot-parts">{job.parts.map((part, index) => part.thread && (
                <button key={index} type="button" onClick={() => open(part.thread!)} title={`Open the work of ${part.name}`}>{part.name}: {part.title}</button>
              ))}</p>}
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
        <section aria-label="Settings">
          <h3>Settings</h3>
          <label><span><b>Ask me before work starts</b><small>You approve each plan in the chat.</small></span>
            <Switch checked={bot.ask} onCheckedChange={(ask) => save({ ask })} /></label>
          <label><span><b>Try stopped parts again</b><small>Up to 3 times, and only if the part did no work yet. Each try uses tokens.</small></span>
            <Switch checked={bot.retry} onCheckedChange={(retry) => save({ retry })} /></label>
          <form onSubmit={(event) => { event.preventDefault(); save({ name: name.trim() || bot.name, rules: rules.trim() }); }}>
            <Field label="Name" htmlFor="bot-name"><TextInput id="bot-name" value={name} maxLength={60} onChange={(event) => setName(event.target.value)} /></Field>
            <Field label="Rules" htmlFor="bot-rules" hint="The bot reads these at the start of each chat.">
              <TextArea id="bot-rules" value={rules} rows={4} maxLength={4000} placeholder="For example: Always let a second worker check the code." onChange={(event) => setRules(event.target.value)} />
            </Field>
            <Button size="orbit" type="submit" variant="outline" disabled={!hasChanges}>Save</Button>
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
