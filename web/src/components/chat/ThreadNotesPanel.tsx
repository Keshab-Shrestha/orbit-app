import { NotebookPen } from "lucide-react";
import { scopeThreadRef } from "@orbit/client-runtime/environment";
import { NOTES_MAX_BYTES, NOTES_RELATIVE_PATH, type EnvironmentId, type ProjectId, type ReadProjectNotesResult, type ThreadId } from "@orbit/contracts";

import { useBotOfChat } from "../../orbit/bots/useBots";
import { useGoalOfChat } from "../../orbit/helpers/useGoalOfChat";
import { useThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

// ADR-181 (S7b). The notes of the project, in the side panel: the file `.orbit/PROJECT.md` in the project folder. Orbit and the project bot keep it. The owner can edit it in
// any editor. The text shows as plain text: it is never parsed as markdown or HTML, so nothing in a note can run or load.

export const NOTES_PATH = NOTES_RELATIVE_PATH;

const PROBLEMS: Readonly<Record<NonNullable<ReadProjectNotesResult["problem"]>, string>> = {
  no_folder: "This project has no folder that can hold a notes file. Orbit cannot keep notes for it.",
  unsafe_path: `${NOTES_PATH} must be a regular file with no other links.`,
  unreadable: "The notes file could not be read.",
};

/** The words of the panel for a result. Pure, so the rules are easy to test. */
export function notesView(result: ReadProjectNotesResult): { readonly kind: "text" | "empty" | "problem"; readonly text: string; readonly note: string | null } {
  if (result.problem !== null) return { kind: "problem", text: PROBLEMS[result.problem], note: null };
  if (!result.exists || result.text.trim() === "") {
    return { kind: "empty", text: `No notes yet. Orbit writes them in ${NOTES_PATH} in the project folder when a job ends.`, note: null };
  }
  return { kind: "text", text: result.text.trim(), note: result.truncated ? `The file is longer. Only the first ${NOTES_MAX_BYTES / 1024} KB are shown.` : null };
}

export function NotesDocument({ result }: { readonly result: ReadProjectNotesResult }) {
  const view = notesView(result);
  return (
    <ThreadDetailsSection headingId="thread-details-notes-heading" title="Notes" icon={NotebookPen}>
      <div className="flex flex-col gap-1 px-1">
        {view.kind === "text" ? (
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-accent/30 px-2 py-1.5 font-sans text-2xs text-foreground/85 [overflow-wrap:anywhere]">{view.text}</pre>
        ) : (
          <p className="px-1.5 text-2xs text-muted-foreground">{view.text}</p>
        )}
        {view.note === null ? null : <p className="px-1.5 text-2xs text-muted-foreground">{view.note}</p>}
        <p className="px-1.5 text-2xs text-muted-foreground">
          File: <code>{NOTES_PATH}</code>. Edit it in any editor.
        </p>
      </div>
    </ThreadDetailsSection>
  );
}

function NotesOfProject({ environmentId, projectId }: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId }) {
  const query = useEnvironmentQuery(serverEnvironment.projectNotes({ environmentId, input: { projectId } }));
  if (query.error !== null) {
    return (
      <ThreadDetailsSection headingId="thread-details-notes-heading" title="Notes" icon={NotebookPen}>
        <p role="status" className="px-2.5 text-2xs text-muted-foreground">The project notes could not be loaded.</p>
      </ThreadDetailsSection>
    );
  }
  if (query.data === null) return null;
  return <NotesDocument result={query.data} />;
}

interface ThreadNotesPanelProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/** Shows only in a chat with the project bot or with a team, so the other chats do not read the file. */
export function ThreadNotesPanel({ environmentId, threadId }: ThreadNotesPanelProps) {
  const { goal } = useGoalOfChat(environmentId, threadId);
  const shell = useThreadShell(scopeThreadRef(environmentId, threadId));
  const bot = useBotOfChat(threadId);
  if ((goal === null && bot === null) || shell === null) return null;
  return <NotesOfProject environmentId={environmentId} projectId={shell.projectId} />;
}
