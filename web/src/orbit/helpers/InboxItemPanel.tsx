import type { EnvironmentId, ThreadId } from "@orbit/contracts";
import { Link } from "@tanstack/react-router";

import { Button } from "../../components/ui/button";
import { useRunOutcome } from "../inbox/useRunOutcome";
import { Chip, Mono } from "../ui";
import { Modal } from "./Modal";

// ADR-148. The detail of one Inbox row. It slides in from the right and has a close button, as the agent panel does.

const RESULT_LIMIT = 6000;

export interface InboxItem {
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  /** Short text above the detail: "Needs you", "Failed", "Finished". */
  readonly status: string;
  readonly agentName: string | null;
  /** True for a Board task. The "Open task" button shows only then. A scheduled run has no Board task. */
  readonly isBoardTask?: boolean;
  /** Facts about the last run: when it ran and why it failed. Shown under the detail. */
  readonly runNote?: string | undefined;
  /** The chat of the run. The "Open chat" button shows only when it exists. */
  readonly onOpenChat?: (() => void) | undefined;
  /** The chat of a scheduled run. The panel reads its result and changed files. */
  readonly thread?: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | undefined;
}

const FALLBACK = "The result and the files of this run are in its chat. Open the chat to read the answer and see the changed files.";
const SECTION_TITLE = "text-[length:var(--orbit-text-caption)] font-semibold text-[var(--orbit-fg-2)]";
const LINE = "text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]";

function RunOutcomeView({ environmentId, threadId }: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId }) {
  const outcome = useRunOutcome(environmentId, threadId);
  if (outcome.status === "loading") return <p className={LINE}>Loading the result…</p>;
  if (outcome.status !== "ready") return <p className={LINE}>{FALLBACK}</p>;
  const text = outcome.text ?? "";
  const cut = text.length > RESULT_LIMIT;
  return (
    <>
      <section className="flex flex-col gap-1">
        <h3 className={SECTION_TITLE}>Result</h3>
        {text === "" ? (
          <p className={LINE}>The run gave no text.</p>
        ) : (
          <>
            <p className="max-h-72 overflow-y-auto whitespace-pre-wrap text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)] [overflow-wrap:anywhere]">{cut ? text.slice(0, RESULT_LIMIT) : text}</p>
            {cut ? <p className={LINE}>Open the chat for the full answer</p> : null}
          </>
        )}
      </section>
      <section className="flex flex-col gap-1">
        <h3 className={SECTION_TITLE}>Files</h3>
        {outcome.files.length === 0 ? (
          <p className={LINE}>No file changed</p>
        ) : (
          <ul aria-label="Files changed by the run" className="flex max-h-48 flex-col gap-1 overflow-y-auto">
            {outcome.files.map((file) => (
              <li key={file.path} className="flex items-center gap-2">
                <Mono className="min-w-0 flex-1 break-all">{file.path}</Mono>
                {file.additions !== undefined ? <Mono>{`+${file.additions} -${file.deletions ?? 0}`}</Mono> : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export function InboxItemPanel({ item, onClose }: { readonly item: InboxItem; readonly onClose: () => void }) {
  return (
    <Modal title={item.title} variant="drawer" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Chip>{item.status}</Chip>
          <Chip>{item.agentName ?? "Not assigned"}</Chip>
        </div>
        {item.detail && item.detail.trim() !== "" ? (
          <p className="whitespace-pre-wrap text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)] [overflow-wrap:anywhere]">{item.detail}</p>
        ) : null}
        {item.runNote ? <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)] [overflow-wrap:anywhere]">{item.runNote}</p> : null}
        {item.thread ? (
          <RunOutcomeView environmentId={item.thread.environmentId} threadId={item.thread.threadId} />
        ) : item.onOpenChat ? (
          <p className={LINE}>{FALLBACK}</p>
        ) : null}
        <div className="flex gap-1.5">
          {item.isBoardTask ? (
            <Button size="orbit" variant="default" render={<Link to="/orbit/work" search={{ tab: "board" }} hash={item.id} />}>
              Open task
            </Button>
          ) : null}
          {item.onOpenChat ? (
            <Button size="orbit" variant="outline" onClick={item.onOpenChat}>
              Open chat
            </Button>
          ) : null}
          <Button size="orbit" variant="outline" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Modal>
  );
}
