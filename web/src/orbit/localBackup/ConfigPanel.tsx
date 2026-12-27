import type { LocalBackupCheck, LocalBackupConfig } from "../api";
import { ErrorLine, Field, TextInput } from "../overview/controls";
import { Button } from "../../components/ui/button";
import { StatusDot } from "../ui";
import { CHECK_STATUS, isChanged, type ConfigDraft } from "./draft";

export interface ConfigPanelProps {
  readonly config: LocalBackupConfig;
  readonly check: LocalBackupCheck;
  readonly draft: ConfigDraft;
  readonly onDraft: (next: ConfigDraft) => void;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onSave: () => void;
}

/** The server settings. Closed at first. The last check shows in the summary line. */
export function ConfigPanel({ config, check, draft, onDraft, busy, error, onSave }: ConfigPanelProps) {
  const status = CHECK_STATUS[check];
  const changed = isChanged(draft, config);
  const set = (patch: Partial<ConfigDraft>) => onDraft({ ...draft, ...patch });
  return (
    <details className="group rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)]">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-[var(--orbit-radius-md)] px-4 py-2.5 text-[length:var(--orbit-text-body)] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)] [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-2">
          <span aria-hidden="true" className="text-[var(--orbit-fg-3)] transition-transform group-open:rotate-90">
            &gt;
          </span>
          Server configuration
        </span>
        <StatusDot tone={status.tone} label={status.word} />
      </summary>
      <div className="flex flex-col gap-3 border-t border-[var(--orbit-border)] p-4">
        <Field label="Server address">
          {(id) => (
            <TextInput id={id} value={draft.url} onChange={(e) => set({ url: e.target.value })} spellCheck={false} autoComplete="off" />
          )}
        </Field>
        <Field label="Model name">
          {(id) => (
            <TextInput id={id} value={draft.model} onChange={(e) => set({ model: e.target.value })} spellCheck={false} autoComplete="off" />
          )}
        </Field>
        <Field
          label="Key (optional)"
          hint={`${config.hasKey ? "A key is stored. Type a new one to replace it. " : ""}This preview keeps the key in memory only. The real app keeps it in the Keychain.`}
        >
          {(id) => (
            <TextInput id={id} type="password" value={draft.key} onChange={(e) => set({ key: e.target.value })} autoComplete="off" placeholder={config.hasKey ? "Stored" : "No key"} />
          )}
        </Field>
        <Field label="Timeout (seconds)">
          {(id) => (
            <TextInput id={id} inputMode="numeric" className="w-28" value={draft.timeout} onChange={(e) => set({ timeout: e.target.value })} />
          )}
        </Field>
        <div className="flex items-center gap-3">
          <Button size="orbit" variant="default" disabled={busy || !changed} onClick={onSave}>
            {busy ? "Saving..." : "Save"}
          </Button>
          <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
            Save clears the temporary conversation. Only loopback addresses are allowed.
          </p>
        </div>
        <ErrorLine>{error}</ErrorLine>
      </div>
    </details>
  );
}
