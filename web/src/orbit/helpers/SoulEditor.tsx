import { useState } from "react";

import type { SoulVersion } from "../api";
import { cn } from "../../lib/utils";
import { Button } from "../../components/ui/button";
import { Mono } from "../ui";
import { SOUL_MAX } from "./agentForm";
import { ErrorLine, Field, TextArea } from "./controls";
import { ago } from "./format";

export interface SoulEditorProps {
  /** Newest first. The first entry is the current version. */
  readonly versions: ReadonlyArray<SoulVersion>;
  /** The current soul text of the agent. */
  readonly initial: string;
  readonly now: Date;
  /** Saves the text as a new version. */
  readonly onSave: (text: string) => Promise<void>;
}

/** One Markdown soul: edit it, save it as a new version, read an older version and restore it. */
export function SoulEditor({ versions, initial, now, onSave }: SoulEditorProps) {
  const [draft, setDraft] = useState(initial);
  const [picked, setPicked] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const current = versions[0];
  const old = picked === null || picked === current?.version ? undefined : versions.find((version) => version.version === picked);
  const changed = draft !== initial;

  const save = (text: string) => {
    setSaving(true);
    setError(null);
    onSave(text).then(
      () => {
        setSaving(false);
        setPicked(null);
        setDraft(text);
      },
      (cause: unknown) => {
        setSaving(false);
        setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
  };

  return (
    <form
      aria-label="Edit soul"
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !saving && old === undefined) save(draft);
      }}
    >
      {old ? (
        <div className="flex flex-col gap-2">
          <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
            You look at <Mono>v{old.version}</Mono>, an older version.{" "}
            <button type="button" className="cursor-pointer underline" onClick={() => setPicked(null)}>
              Back to the current version
            </button>
          </p>
          <pre
            aria-label={`Soul version ${old.version}`}
            className="max-h-72 overflow-auto rounded-[var(--orbit-radius-md)] bg-[var(--orbit-surface-2)] p-3 font-mono text-[length:var(--orbit-text-caption)] leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]"
          >
            {old.text === "" ? "Nothing written." : old.text}
          </pre>
          <div className="flex justify-end">
            <Button size="orbit" variant="outline" disabled={saving} onClick={() => save(old.text)}>
              Restore
            </Button>
          </div>
        </div>
      ) : (
        <>
          <Field label="Soul (Markdown)" htmlFor="soul-text">
            <TextArea
              id="soul-text"
              value={draft}
              rows={12}
              maxLength={SOUL_MAX}
              className="font-mono"
              placeholder="Who the agent is, how it works and its rules."
              onChange={(event) => setDraft(event.target.value)}
            />
          </Field>
          <div className="flex items-center justify-end gap-2">
            <span role="status" className="mr-auto text-xs text-muted-foreground">{saving ? "Saving…" : changed ? "Unsaved changes" : "Up to date"}</span>
            {changed ? (
              <Button size="orbit" variant="outline" onClick={() => setDraft(initial)}>Discard</Button>
            ) : null}
            <Button size="orbit" type="submit" variant="default" disabled={!changed || saving}>
              {saving ? "Saving" : "Save as new version"}
            </Button>
          </div>
        </>
      )}
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      <div className="flex flex-col gap-1">
        <h3 className="text-[length:var(--orbit-text-caption)] font-semibold text-[var(--orbit-fg-3)]">Versions</h3>
        <ol aria-label="Soul versions" className="flex flex-col">
          {versions.map((version) => {
            const active = version.version === (old?.version ?? current?.version);
            return (
              <li key={version.version}>
                <button
                  type="button"
                  aria-current={active ? "true" : undefined}
                  onClick={() => setPicked(version.version === current?.version ? null : version.version)}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-3 rounded-[var(--orbit-radius-md)] px-2 py-1.5 text-left text-[length:var(--orbit-text-body)] outline-none hover:bg-[var(--orbit-surface-2)] focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)]",
                    active && "bg-[var(--orbit-surface-2)]",
                  )}
                >
                  <Mono>v{version.version}</Mono>
                  <span className="flex-1 text-[var(--orbit-fg-2)]">
                    {version.version === current?.version ? "Current" : "Older"}
                  </span>
                  <Mono>{ago(version.savedAt, now)}</Mono>
                </button>
              </li>
            );
          })}
        </ol>
      </div>
    </form>
  );
}
