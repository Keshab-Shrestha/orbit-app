import { useVoiceActions } from "../voice/voiceActions";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import type { OrbitApi, ReplyDraft } from "../api";
import { ConfirmDialog } from "../overview/ConfirmDialog";
import { Tabs } from "../../components/ui/tabs";
import { Button } from "../../components/ui/button";
import { ReplyCard, isOpenReply } from "../overview/ReplyCard";
import { ReplyCompose } from "../overview/ReplyCompose";
import { EmptyState, Section } from "../ui";

/** Shown while no message channel is connected (ADR-028). */
export const NO_CHANNELS_NOTICE = "No message channels connected yet. Drafts will appear here when a channel is on.";

/** Shown when drafts can arrive from an agent (ADR-102) and none exists yet. */
export const NO_DRAFTS_HINT = 'No drafts yet. Ask an agent in a chat: "Read my unread Gmail and save reply drafts with reply_draft."';

const loadReplies = (api: OrbitApi) => Promise.all([api.replies.list(), api.replies.status()]);

type Filter = "open" | "done";

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const newestFirst = (rows: ReadonlyArray<ReplyDraft>) =>
  [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

export type RepliesData = Awaited<ReturnType<typeof loadReplies>>;

/** The drafts without the loading. With no channel the page says so, and with no model it hides every drafting control. */
export function RepliesView({
  data: [rows, status],
  api,
  embedded = false,
}: {
  readonly data: RepliesData;
  readonly api: OrbitApi;
  readonly embedded?: boolean;
}) {
  const [filter, setFilter] = useState<Filter>("open");
  const [confirmClear, setConfirmClear] = useState(false);
  const open = rows.filter(isOpenReply);
  const decided = rows.filter((r) => !isOpenReply(r));
  const shown = newestFirst(filter === "open" ? open : decided);
  useVoiceActions([
    { phrases: ["read reply status", "list reply drafts"], run: () => open.length + " open. " + decided.length + " decided." },
    ...shown.map((reply, index) => ({
      phrases: ["read reply draft " + (index + 1), "read reply " + (index + 1)],
      run: () => [reply.app, reply.sender ? "Original sender " + reply.sender : "Sender unknown", reply.state, reply.text].join(". "),
    })),
  ]);
  const showDraftsSection = !embedded || rows.length > 0;
  return (
    <>
      {status.channels ? (
        rows.length === 0 ? (
          <p role="status" data-testid="no-drafts-hint" className="text-[length:var(--orbit-text-body)] text-muted-foreground">
            {NO_DRAFTS_HINT}{" "}
            <Link to="/" className="underline underline-offset-4">
              Start a chat
            </Link>
          </p>
        ) : null
      ) : (
        <p role="status" data-testid="no-channels" className="text-[length:var(--orbit-text-body)] text-[var(--orbit-warn)]">
          {NO_CHANNELS_NOTICE}
        </p>
      )}
      {status.drafting ? (
        <Section title="New draft">
          <ReplyCompose onDraft={(input) => api.replies.draft(input)} />
        </Section>
      ) : null}
      {showDraftsSection ? (
        <Section
          title="Drafts"
          action={
            <Tabs
              label="Draft list"
              value={filter}
              onChange={setFilter}
              items={[
                { id: "open", label: `Open (${open.length})` },
                { id: "done", label: `Done (${decided.length})` },
              ]}
            />
          }
        >
          {shown.length === 0 ? (
            embedded && filter === "open" ? (
              <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
                No open drafts. Switch to Done to review or delete decided drafts.
              </p>
            ) : (
              <EmptyState
                title={filter === "open" ? "No open drafts" : "Nothing inserted or dismissed yet"}
                description={
                  filter === "open"
                    ? status.drafting
                      ? "Paste a message above and Orbit drafts a reply for you to review."
                      : "Drafts that wait for you show here."
                    : "Drafts you insert or dismiss are kept here until you delete them."
                }
              />
            )
          ) : (
            <div className="flex flex-col gap-3">
              {shown.map((reply) => (
                <ReplyCard
                  key={`${reply.id}:${reply.state}:${reply.tone ?? ""}:${reply.text}`}
                  reply={reply}
                  canRegenerate={status.drafting}
                  onEdit={(id, text) => api.replies.edit(id, text)}
                  onRegenerate={(id, tone) => api.replies.regenerate(id, tone)}
                  // Insert marks the draft and gives back its text. The page copies it. Nothing is sent.
                  onInsert={async (id) => {
                    const inserted = await api.replies.insert(id);
                    await copyText(inserted.text);
                  }}
                  onDismiss={(id) => api.replies.dismiss(id)}
                  onCopy={copyText}
                />
              ))}
            </div>
          )}
          {filter === "done" && decided.length > 0 ? (
            <div>
              <Button size="orbit" variant="destructive-outline" onClick={() => setConfirmClear(true)}>
                Delete {decided.length} decided {decided.length === 1 ? "draft" : "drafts"}
              </Button>
              <ConfirmDialog
                open={confirmClear}
                onOpenChange={setConfirmClear}
                title="Delete decided drafts?"
                description="This deletes every inserted and dismissed draft for good, with its message and its text. It cannot be undone. Drafts that wait for you stay."
                confirmLabel="Delete drafts"
                onConfirm={() => api.replies.clear("decided")}
              />
            </div>
          ) : null}
        </Section>
      ) : null}
    </>
  );
}
