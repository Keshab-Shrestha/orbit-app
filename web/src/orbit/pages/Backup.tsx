import { useVoiceActions } from "../voice/voiceActions";
import { useState } from "react";

import { useOrbitApi, useOrbitQuery, type OrbitApi, type LocalBackupState } from "../api";
import { orbitPageMeta } from "../orbitPages";
import { ConfigPanel } from "../localBackup/ConfigPanel";
import { Composer } from "../localBackup/Composer";
import { Conversation } from "../localBackup/Conversation";
import { draftOf, isChanged, toInput } from "../localBackup/draft";
import { ErrorLine, QueryView, useAction } from "../overview/controls";
import { EmptyState, OrbitPage, Section } from "../ui";

const meta = orbitPageMeta("backup");
const PRIVACY =
  "Only this panel's messages are included. Your server may retain or forward them. Cloud chats, notes, files and permissions stay separate.";

function Panel({ data }: { readonly data: LocalBackupState }) {
  const api = useOrbitApi();
  const save = useAction();
  const check = useAction();
  const send = useAction();
  const [draft, setDraft] = useState(() => draftOf(data.config));
  const [text, setText] = useState("");
  const [pending, setPending] = useState<string | null>(null);

  const onSave = async () => {
    if (await save.run(() => api.localBackup.save(toInput(draft)))) setDraft((d) => ({ ...d, key: "" }));
  };
  const onSend = async () => {
    const body = text;
    setPending(body);
    if (await send.run(() => api.localBackup.send(body))) setText("");
    setPending(null);
  };
  const onCheck = () => void check.run(() => api.localBackup.check());
  useVoiceActions([
    { phrases: ["read local chat privacy"], run: () => PRIVACY },
    { phrases: ["check local server"], run: async () => {
      if (check.busy || send.busy || save.busy) return "Local chat is busy.";
      return await check.run(() => api.localBackup.check()) ? "Check finished. Review local server status." : "Check failed.";
    } },
  ]);
  const onClear = () => {
    send.clearError();
    void api.localBackup.clear();
  };

  return (
    <>
      <ConfigPanel
        config={data.config}
        check={data.check}
        draft={draft}
        onDraft={setDraft}
        busy={save.busy}
        error={save.error}
        onSave={() => void onSave()}
      />
      <Section title="Temporary side chat">
        <p className="text-[length:var(--orbit-text-caption)] leading-4 text-[var(--orbit-fg-3)]">{PRIVACY}</p>
        <Conversation messages={data.messages} model={data.config.model} usage={data.usage} pending={pending} />
        <Composer
          text={text}
          onText={setText}
          sending={send.busy}
          checking={check.busy}
          unsaved={isChanged(draft, data.config)}
          hasMessages={data.messages.length > 0}
          onSend={() => void onSend()}
          onCheck={onCheck}
          onClear={onClear}
        />
        <ErrorLine>{send.error ?? check.error}</ErrorLine>
      </Section>
    </>
  );
}

const load = (api: OrbitApi) => api.localBackup.get();
const loadStatus = (api: OrbitApi) => api.localBackup.status();

function Connected() {
  const query = useOrbitQuery(["localBackup"], load);
  return (
    <QueryView query={query} what="the local backup">
      {(data) => <Panel data={data} />}
    </QueryView>
  );
}

/** Shown while the local model server is not part of this build (M2). Nothing is saved or sent. */
export const BACKUP_NOT_CONNECTED = "Local side chat: not connected yet";

export function BackupPage({embedded=false}:{embedded?:boolean}={}) {
  const status = useOrbitQuery(["localBackup"], loadStatus);
  const content = (
      <QueryView query={status} what="the local backup">
        {(s) =>
          s.available ? (
            <Connected />
          ) : (
            <EmptyState
              title={BACKUP_NOT_CONNECTED}
              description="The side chat with a local model server comes with the model gateway. Until then Orbit saves no address and sends no message."
            />
          )
        }
      </QueryView>
  );
  return embedded ? <Section title="Local side chat">{content}</Section> : (
    <OrbitPage title="Local side chat" description={meta.description} pageId={meta.id}>{content}
    </OrbitPage>
  );
}
