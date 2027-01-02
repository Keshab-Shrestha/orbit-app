import type { EnvironmentId, ProjectId } from "@orbit/contracts";
import { useState } from "react";

import { NOTES_PATH, notesView } from "../../components/chat/ThreadNotesPanel";
import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { readNotes, type Note } from "./notesModel";
import type { Bot } from "./useBots";
import "./bots.css";

/** A longer note opens on a click. */
const SHORT = 220;
const SHOWN = 8;

function NoteEntry({ note }: { readonly note: Note }) {
  const [open, setOpen] = useState(false);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const long = note.lines.join(" ").length > SHORT;
  return (
    <li>
      <h3>{note.at ? <time dateTime={note.at}>{formatDayAwareTimestamp(note.at, timestampFormat)}</time> : note.title}</h3>
      {/* Plain text. It never parses markdown or HTML, so nothing in a note can run or load. */}
      <div data-short={(long && !open) || undefined}>{note.lines.map((line, index) => (
        <p key={index} data-item={line.startsWith("- ") || undefined}>{line.startsWith("- ") ? line.slice(2) : line}</p>
      ))}</div>
      {long && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Show less" : "Read all"}</button>}
    </li>
  );
}

/** What Orbit and the bot wrote down about the project, newest first. */
export function ProjectNotes({ bot, environmentId }: { readonly bot: Bot; readonly environmentId: EnvironmentId }) {
  const query = useEnvironmentQuery(serverEnvironment.projectNotes({ environmentId, input: { projectId: bot.project as ProjectId } }));
  const [all, setAll] = useState(false);
  const view = query.data === null ? null : notesView(query.data);
  const notes = view?.kind === "text" ? readNotes(view.text) : [];
  return (
    <section className="bot-notes" aria-label="Notes">
      <h2>Notes</h2>
      <p>Finished jobs and decisions. Every chat with the bot reads them.</p>
      {view === null ? <p>{query.error === null ? "Loading notes…" : "The notes could not be loaded."}</p>
        : view.kind === "text" ? <ol>{(all ? notes : notes.slice(0, SHOWN)).map((note, index) => <NoteEntry key={index} note={note} />)}</ol>
        : <p className="bot-empty">{view.text}</p>}
      {!all && notes.length > SHOWN && <button type="button" className="bot-more" onClick={() => setAll(true)}>Show {notes.length - SHOWN} older</button>}
      {view?.note && <p>{view.note}</p>}
      {view?.kind === "text" && <small>To change a note, edit <code>{NOTES_PATH}</code> in the project folder.</small>}
    </section>
  );
}
