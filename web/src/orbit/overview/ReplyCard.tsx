import { useState } from "react";

import type { ReplyDraft, ReplyDraftState, ReplyTone } from "../api";
import { Card, Chip, Mono, StatusDot, type OrbitStatusTone } from "../ui";
import { ErrorLine, TextArea, useAction } from "./controls";
import { Button } from "../../components/ui/button";
import { REPLY_TONES } from "./tones";

const STATE: Record<ReplyDraftState, { tone: OrbitStatusTone; word: string }> = {
  drafting: { tone: "live", word: "Drafting" },
  ready: { tone: "success", word: "Ready" },
  failed: { tone: "danger", word: "Failed" },
  inserted: { tone: "idle", word: "Inserted" },
  cancelled: { tone: "idle", word: "Dismissed" },
};

export const isOpenReply = (reply: ReplyDraft) =>
  reply.state === "drafting" || reply.state === "ready" || reply.state === "failed";

export interface ReplyCardProps {
  readonly reply: ReplyDraft;
  readonly onEdit: (id: string, text: string) => Promise<unknown>;
  readonly onRegenerate: (id: string, tone: ReplyTone) => Promise<unknown>;
  /** Marks the draft inserted. It sends nothing (ADR-028). The page puts the text on the clipboard. */
  readonly onInsert: (id: string) => Promise<unknown>;
  readonly onDismiss: (id: string) => Promise<unknown>;
  /** Can a model rewrite the draft? When false, the tone chips and "Regenerate" are not shown. */
  readonly canRegenerate: boolean;
  /** Copies text. Resolves true when it worked. */
  readonly onCopy: (text: string) => Promise<boolean>;
}

export function ReplyCard({ reply, onEdit, onRegenerate, onInsert, onDismiss, canRegenerate, onCopy }: ReplyCardProps) {
  const action = useAction();
  const [text, setText] = useState(reply.text);
  const [copied, setCopied] = useState(false);
  const open = isOpenReply(reply);
  const state = STATE[reply.state];
  const tone = reply.tone ?? "friendly";
  const canEdit = reply.state === "ready";

  const copy = async () => {
    const ok = await onCopy(text);
    setCopied(ok);
    if (ok) setTimeout(() => setCopied(false), 1500);
  };

  return (
    <Card className="flex flex-col gap-3" data-testid="reply-card" data-state={reply.state}>
      <div className="flex flex-wrap items-center gap-2">
        <Chip>{reply.app}</Chip>
        {reply.sender ? (
          <span className="text-[length:var(--orbit-text-body)] font-medium">{reply.sender}</span>
        ) : null}
        <span className="flex-1" />
        <StatusDot tone={state.tone} label={state.word} />
      </div>

      <blockquote className="m-0 rounded-r-[var(--orbit-radius-sm)] border-l-2 border-[var(--orbit-border-hover)] bg-[var(--orbit-inset-bg)] px-3.5 py-2.5 text-[length:var(--orbit-text-body)] leading-relaxed break-words text-[var(--orbit-fg-2)]">
        {reply.message}
      </blockquote>

      {open && canRegenerate ? (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Tone">
          {REPLY_TONES.map((candidate) => (
            <button
              key={candidate}
              type="button"
              aria-pressed={candidate === tone}
              disabled={action.busy || reply.state === "drafting"}
              onClick={() => void action.run(() => onRegenerate(reply.id, candidate))}
              className="h-6 cursor-pointer rounded-full border border-[var(--orbit-border)] px-3 text-[length:var(--orbit-text-caption)] font-medium capitalize text-[var(--orbit-fg-2)] outline-none transition-[background-color,border-color,color,transform] duration-150 hover:border-[var(--orbit-border-hover)] hover:text-[var(--orbit-fg)] active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)] disabled:cursor-default disabled:opacity-50 aria-pressed:border-[var(--orbit-border-hover)] aria-pressed:bg-[var(--orbit-card-bg-hover)] aria-pressed:text-[var(--orbit-fg)] aria-pressed:shadow-[var(--orbit-shadow-sm)]"
            >
              {candidate}
            </button>
          ))}
        </div>
      ) : !open && reply.tone !== undefined ? (
        <Mono>Tone: {tone}</Mono>
      ) : null}

      {reply.state === "drafting" ? (
        <p role="status" className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-3)]">
          Drafting a {tone} reply...
        </p>
      ) : reply.state === "failed" ? (
        <p role="alert" className="text-[length:var(--orbit-text-body)] text-[var(--orbit-danger)]">
          {reply.error ?? "The draft failed."} Try again.
        </p>
      ) : (
        <TextArea
          aria-label={`Draft reply to ${reply.sender ?? reply.app}`}
          value={text}
          readOnly={!canEdit}
          rows={3}
          onChange={(event) => setText(event.target.value)}
          onBlur={() => {
            if (canEdit && text !== reply.text) void action.run(() => onEdit(reply.id, text));
          }}
        />
      )}
      <ErrorLine>{action.error}</ErrorLine>

      {open ? (
        <div className="flex flex-wrap items-center gap-2">
          {canRegenerate ? (
            <Button size="orbit" variant="outline"
              disabled={action.busy || reply.state === "drafting"}
              onClick={() => void action.run(() => onRegenerate(reply.id, tone))}
            >
              {reply.state === "failed" ? "Try again" : "Regenerate"}
            </Button>
          ) : null}
          <Button size="orbit" variant="outline" disabled={!canEdit || text.trim() === ""} onClick={() => void copy()}>
            {copied ? "Copied" : "Copy"}
          </Button>
          <span className="flex-1" />
          <Button size="orbit" variant="outline" disabled={action.busy} onClick={() => void action.run(() => onDismiss(reply.id))}>
            Dismiss
          </Button>
          <Button size="orbit"
            variant="default"
            title="Marks the draft inserted and copies its text. Orbit sends nothing."
            disabled={!canEdit || action.busy || text.trim() === ""}
            onClick={() => void action.run(() => onInsert(reply.id))}
          >
            Insert
          </Button>
        </div>
      ) : null}
    </Card>
  );
}
