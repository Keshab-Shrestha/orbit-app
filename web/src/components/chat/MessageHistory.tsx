import { useState } from "react";
import { GitForkIcon, HistoryIcon, Undo2Icon } from "lucide-react";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import type { ThreadId } from "@orbit/contracts";
import type { ChatMessage } from "../../types";

export type HistoryActions = (
  message: ChatMessage,
  source?: ThreadId,
) => {
  forkReason: string;
  rewindReason: string;
  fork: () => Promise<void>;
  rewind: () => void;
};
export function MessageHistory({
  message,
  source,
  actions,
}: {
  message: ChatMessage;
  source?: ThreadId | undefined;
  actions: HistoryActions;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const user = message.role === "user";
  const state = open ? actions(message, source) : null;
  const action =
    "flex w-full items-start gap-2 rounded-md p-2 text-left hover:bg-muted disabled:opacity-60 disabled:cursor-not-allowed";
  if (
    message.streaming ||
    !message.runId ||
    (user && message.inputIntent && !["turn_start", "queued_turn"].includes(message.inputIntent))
  )
    return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        type="button"
        data-chat-history=""
        aria-label="Fork or rewind chat"
        title="Fork or rewind chat"
        disabled={busy}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground aria-expanded:bg-muted"
      >
        <HistoryIcon className={busy ? "size-3.5 animate-pulse" : "size-3.5"} />
      </PopoverTrigger>
      <PopoverPopup
        side="top"
        align={user ? "end" : "start"}
        padding="compact"
        width="sm"
        aria-label="Chat history actions"
      >
        {state && (
          <div className="grid gap-1 text-xs leading-relaxed">
            <button
              type="button"
              className={action}
              disabled={!!state.forkReason || busy}
              onClick={() => {
                setOpen(false);
                setBusy(true);
                void actions(message, source)
                  .fork()
                  .finally(() => setBusy(false));
              }}
            >
              <GitForkIcon className="mt-0.5 size-4 shrink-0" />
              <span>
                <strong className="block font-medium">Fork from here</strong>
                <span className="text-muted-foreground">
                  {state.forkReason ||
                    (user
                      ? "Open a new chat with this prompt ready to edit."
                      : "Continue in a new chat through this reply. The original stays intact.")}
                </span>
              </span>
            </button>
            <button
              type="button"
              className={action}
              disabled={!!state.rewindReason || busy}
              onClick={() => {
                setOpen(false);
                actions(message, source).rewind();
              }}
            >
              <Undo2Icon className="mt-0.5 size-4 shrink-0" />
              <span>
                <strong className="block font-medium">
                  {user ? "Rewind and edit" : "Rewind to this reply"}
                </strong>
                <span className="text-muted-foreground">
                  {state.rewindReason ||
                    (user
                      ? "Remove this turn and later turns. Edit the original prompt."
                      : "Keep this reply and remove later turns.")}
                </span>
              </span>
            </button>
          </div>
        )}
      </PopoverPopup>
    </Popover>
  );
}
