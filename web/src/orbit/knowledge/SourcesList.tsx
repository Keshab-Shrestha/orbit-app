import { macDesktop, computerName } from "../../lib/macDefaults";
import { FolderPlus, RefreshCw } from "lucide-react";
import { useState } from "react";

import type { BrainSource, BrainSourceStatus } from "../api";
import { Chip, EmptyState, Mono, StatusDot, type OrbitStatusTone } from "../ui";
import { ConfirmButton, Field, Switch, TextInput } from "./controls";
import { Button } from "../../components/ui/button";
import { Dialog } from "./Dialog";
import { timeAgo } from "./time";

const TONE: Record<BrainSourceStatus, OrbitStatusTone> = {
  idle: "idle",
  synced: "success",
  syncing: "live",
  failed: "danger",
  missing: "warn",
};
const WORD: Record<BrainSourceStatus, string> = {
  idle: "Off",
  synced: "Synced",
  syncing: "Syncing",
  failed: "Sync failed",
  missing: "Folder not found",
};

/** The consent text of the Add dialog. The owner reads it before Orbit reads a folder. */
export const CONSENT_TEXT =
  "Orbit reads .md, .markdown and .txt files in this folder and subfolders. For PDFs or images, use Import files. It never changes them. Turn off to stop and remove what Orbit learned.";

const ERROR_TEXT: Record<string, string> = {
  path_not_accessible: "macOS may need your OK: System Settings > Privacy & Security > Files and Folders",
  path_too_broad: "Choose a smaller folder",
};

/** What to show for the error code of a source, or null when there is none. */
export function sourceErrorText(code: string | null | undefined): string | null {
  if (!code) return null;
  return ERROR_TEXT[code] ?? `The last sync stopped (${code}).`;
}

/** A folder path starts at the home folder (~) or the root (/). Returns an error text or null. */
export function pathError(path: string): string | null {
  const clean = path.trim();
  if (clean === "") return "Type the path of a folder.";
  if (!/^(~|\/)/.test(clean)) return "Start the path with ~ or /.";
  return null;
}

export function SourcesList({
  sources,
  now,
  busy,
  onAdd,
  onToggle,
  onSync,
  onRemove,
}: {
  readonly sources: ReadonlyArray<BrainSource>;
  readonly now: Date;
  readonly busy: boolean;
  readonly onAdd: (path: string, enabled: boolean) => Promise<unknown>;
  readonly onToggle: (id: string, enabled: boolean) => void;
  readonly onSync: (id: string) => void;
  readonly onRemove: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState("");
  const [touched, setTouched] = useState(false);
  const [readIt, setReadIt] = useState(false);
  const error = pathError(path);
  const close = () => {
    setOpen(false);
    setPath("");
    setTouched(false);
    setReadIt(false);
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex justify-end">
        <Button size="orbit" variant="outline" onClick={() => setOpen(true)}>
          <FolderPlus aria-hidden="true" />
          Add source
        </Button>
      </div>
      {sources.length === 0 && macDesktop ? <p className="text-sm text-muted-foreground">Add a source to sync Markdown and text files with local search.</p> : sources.length === 0 ? (
        <EmptyState
          title="No source folders"
          description="Add a folder and turn on Read this folder. Markdown and text files enter local search. Use Sync after changes."
        />
      ) : (
        <ul className="divide-y divide-[var(--orbit-border)] rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)]">
          {sources.map((source) => (
            <li key={source.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5">
              <div className="min-w-0 flex-1 basis-60">
                <Mono className="block break-all text-[var(--orbit-fg)]">{source.path}</Mono>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <StatusDot tone={TONE[source.status]} label={WORD[source.status]} />
                  <span className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)] tabular-nums">
                    {source.noteCount} notes
                    {source.lastSyncAt ? ` · last read ${timeAgo(source.lastSyncAt, now)}` : " · never read"}
                    {source.skippedCount ? ` · ${source.skippedCount} skipped` : ""}
                  </span>
                  {source.includeDocuments ? <Chip>with documents</Chip> : null}
                </div>
                {sourceErrorText(source.errorCode) ? (
                  <p className="mt-1 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
                    {sourceErrorText(source.errorCode)}
                  </p>
                ) : null}
              </div>
              <Switch
                checked={source.enabled}
                disabled={busy}
                label={source.enabled ? "On" : "Off"}
                onChange={(next) => onToggle(source.id, next)}
              />
              <span className="flex gap-1.5">
                <Button size="orbit" variant="outline"
                  disabled={busy || !source.enabled || source.status === "syncing"}
                  onClick={() => onSync(source.id)}
                  aria-label={`Sync ${source.path}`}
                >
                  <RefreshCw aria-hidden="true" />
                  Sync
                </Button>
                <ConfirmButton label="Remove" confirmLabel="Remove source" disabled={busy} onConfirm={() => onRemove(source.id)} />
              </span>
            </li>
          ))}
        </ul>
      )}
      <Dialog
        open={open}
        title="Add a source folder"
        onClose={close}
        footer={
          <>
            <Button size="orbit" variant="outline" onClick={close}>Cancel</Button>
            <Button size="orbit"
              variant="default"
              disabled={busy}
              onClick={async () => {
                setTouched(true);
                if (error) return;
                await onAdd(path, readIt);
                close();
              }}
            >
              Add source
            </Button>
          </>
        }
      >
        <Field
          label="Folder path"
          hint={`The folder must exist on this ${computerName}.`}
          error={touched ? (error ?? undefined) : undefined}
        >
          {(id) => (
            <TextInput
              id={id}
              value={path}
              placeholder="~/Documents/notes"
              spellCheck={false}
              aria-invalid={touched && error !== null}
              onChange={(event) => setPath(event.target.value)}
              className="font-[family-name:var(--orbit-font-mono)]"
            />
          )}
        </Field>
        <div className="mt-3 flex flex-col gap-1">
          <Switch checked={readIt} onChange={setReadIt} label="Read this folder" />
          <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">{CONSENT_TEXT}</p>
        </div>
      </Dialog>
    </div>
  );
}
