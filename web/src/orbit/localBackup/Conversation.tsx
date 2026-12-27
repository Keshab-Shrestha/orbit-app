import { useState } from "react";

import type { LocalBackupTurn, LocalBackupUsage } from "../api";
import { Button } from "../../components/ui/button";
import { Card } from "../ui";
import { formatSeconds } from "./draft";

function MessageCard({ label, text, note }: { readonly label: string; readonly text: string; readonly note?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <Card className="flex flex-col gap-1.5 bg-[var(--orbit-surface-2)] p-3">
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 truncate text-[length:var(--orbit-text-caption)] font-semibold text-[var(--orbit-fg-2)]">{label}</span>
        {note ? (
          <span role="status" className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">{note}</span>
        ) : (
          <Button size="orbit" variant="outline" className="h-6 px-2 text-[length:var(--orbit-text-caption)]" onClick={copy} aria-label={`Copy message from ${label}`}>
            {copied ? "Copied" : "Copy"}
          </Button>
        )}
      </div>
      <p className="whitespace-pre-wrap break-words text-[length:var(--orbit-text-body)] leading-5">{text}</p>
    </Card>
  );
}

export interface ConversationProps {
  readonly messages: ReadonlyArray<LocalBackupTurn>;
  readonly model: string;
  readonly usage: LocalBackupUsage | null;
  /** Text that was sent and has no answer yet. */
  readonly pending: string | null;
}

/** The temporary conversation: one card per message, then the line about the last answer. */
export function Conversation({ messages, model, usage, pending }: ConversationProps) {
  if (messages.length === 0 && pending === null) {
    return (
      <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-3)]">
        No messages yet. Write one below to try the local server.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <ul className="m-0 flex list-none flex-col gap-3 p-0" aria-label="Backup conversation">
        {messages.map((turn) => (
          <li key={turn.id}>
            <MessageCard label={turn.role === "user" ? "You" : `Local backup · ${model}`} text={turn.content} />
          </li>
        ))}
        {pending !== null ? (
          <li>
            <MessageCard label="You" text={pending} note="Sending..." />
          </li>
        ) : null}
      </ul>
      {usage ? (
        <p className="text-[length:var(--orbit-text-caption)] leading-4 text-[var(--orbit-fg-3)]">
          Last answer: {formatSeconds(usage.durationMs)} total · {usage.inputTokens} input / {usage.outputTokens} output tokens.
          Non-streaming; this is completion time, not first-token latency.
        </p>
      ) : null}
    </div>
  );
}
