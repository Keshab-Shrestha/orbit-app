import { History } from "lucide-react";
import { useCallback, useState } from "react";
import { Button } from "../../components/ui/button";
import { useOrbitApi, useOrbitQuery, type OrbitApi, type Skill } from "../api";
import { DiffView } from "../helpers/ImprovementsSection";
import { ErrorLine, LoadState } from "../ui";
import { ConfirmButton } from "./controls";
import { Dialog } from "./Dialog";

function ComparedVersion({
  skill, version, onClose,
}: {
  readonly skill: Skill;
  readonly version: string;
  readonly onClose: () => void;
}) {
  const api = useOrbitApi();
  const load = useCallback((client: OrbitApi) => client.skills.compareVersion(skill.id, version), [skill.id, version]);
  const query = useOrbitQuery(["skills"], load);
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (query.status === "loading") return <LoadState>Loading comparison…</LoadState>;
  if (query.status === "error") return <ErrorLine>{query.error.message}</ErrorLine>;
  const { current, previous, currentToken } = query.data;
  const same = current.name === previous.name && current.description === previous.description && current.body === previous.body;
  const compareText = ({ name, description, body }: typeof current) =>
    [`Name: ${name}`, `Description: ${description}`, "", body].join("\n");

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {version === "legacy" && <p className="text-sm text-muted-foreground">The previous backup only includes instructions. Your current name and description are kept.</p>}
      {same ? <p className="text-sm text-muted-foreground">This version matches the current skill.</p> : (
        <>
          <p className="text-sm text-muted-foreground">Changes from the current skill to the selected version</p>
          <DiffView oldText={compareText(current)} newText={compareText(previous)} />
        </>
      )}
      {skill.archived ? <p className="text-sm text-muted-foreground">Reactivate this skill before restoring an earlier version.</p> : !same && (
        <>
          <p className="text-sm text-muted-foreground">Restoring keeps the current version in history and preserves agent and automation assignments.</p>
          <div className="flex justify-end">
            <ConfirmButton
              key={currentToken}
              label="Restore this version"
              confirmLabel="Confirm restore version"
              disabled={restoring}
              onConfirm={() => {
                setRestoring(true);
                setError(null);
                void api.skills.restoreVersion(skill.id, version, currentToken).then(onClose, (cause: unknown) => {
                  setRestoring(false);
                  setError(cause instanceof Error ? cause.message : String(cause));
                  query.reload();
                });
              }}
            />
          </div>
        </>
      )}
      {error && <ErrorLine>{error}</ErrorLine>}
    </div>
  );
}

function HistoryPanel({ skill, onClose }: { readonly skill: Skill; readonly onClose: () => void }) {
  const load = useCallback((api: OrbitApi) => api.skills.versions(skill.id), [skill.id]);
  const query = useOrbitQuery(["skills"], load);
  const [selected, setSelected] = useState<string | null>(null);
  if (query.status === "loading") return <LoadState>Loading versions…</LoadState>;
  if (query.status === "error") return <ErrorLine>{query.error.message}</ErrorLine>;
  if (query.data.length === 0) return <p className="text-sm text-muted-foreground">Earlier versions appear here after you save changes.</p>;
  const version = query.data.find((entry) => entry.id === selected)?.id ?? query.data[0]!.id;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <label className="grid gap-1 text-sm">
        Compare with
        <select
          className="min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-foreground"
          value={version}
          onChange={(event) => setSelected(event.target.value)}
        >
          {query.data.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.id === "legacy" ? "Previous backup" : `Version ${entry.id}${entry.supersededAt === null ? "" : ` · Saved over ${new Date(entry.supersededAt).toLocaleString()}`}`}
            </option>
          ))}
        </select>
      </label>
      <ComparedVersion key={version} skill={skill} version={version} onClose={onClose} />
    </div>
  );
}

export function SkillHistory({ skill, dirty, busy }: { readonly skill: Skill; readonly dirty: boolean; readonly busy: boolean }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <Button size="orbit" type="button" variant="outline" disabled={dirty || busy} onClick={() => setOpen(true)}>
        <History aria-hidden="true" />
        Version history
      </Button>
      {dirty && <span className="text-xs text-muted-foreground">Save or discard your edits to open history.</span>}
      <Dialog wide title="Skill version history" open={open} onClose={close}>
        {open && <HistoryPanel skill={skill} onClose={close} />}
      </Dialog>
    </>
  );
}
