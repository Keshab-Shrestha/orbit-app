import type { SuggestionSource } from "@orbit/contracts";
import { Link } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { Button } from "../../components/ui/button";
import { useOrbitApi, useOrbitQuery } from "../api";
import type { ImprovementKind } from "../api/improvementTypes";
import { Modal } from "../helpers/Modal";
import { ErrorLine } from "../ui";
import { TextArea, TextInput } from "./controls";
import { useRun } from "./useRun";

type DraftKind = "memory" | ImprovementKind;

export function ChatSuggestionDraft({ source, onClose }: {
  readonly source: SuggestionSource;
  readonly onClose: () => void;
}) {
  const api = useOrbitApi();
  const [kind, setKind] = useState<DraftKind>("memory");
  const [text, setText] = useState("");
  const [queued, setQueued] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useRun(setError);

  return (
    <Modal title="Suggest from chat" onClose={() => { if (busy === null) onClose(); }}>
      <div className="flex flex-col gap-3">
        <p className="break-words text-sm text-muted-foreground">{source.title || "Current chat"}</p>
        {error && <ErrorLine>{error}</ErrorLine>}
        {queued ? (
          <>
            <p role="status" className="text-sm">Queued for review.</p>
            <div className="flex flex-wrap gap-2">
              {kind === "memory" ? (
                <Button size="orbit" render={<Link to="/orbit/memory" search={{ tab: "facts" }} />} onClick={onClose}>
                  Open Memory
                </Button>
              ) : (
                <Button size="orbit" render={<Link to="/orbit/work" search={{ tab: "inbox" }} />} onClick={onClose}>
                  Open inbox
                </Button>
              )}
              <Button size="orbit" variant="outline" onClick={onClose}>Close</Button>
            </div>
          </>
        ) : (
          <>
            <label className="flex flex-col gap-1 text-sm">
              Suggestion type
              <select className="rounded-md border border-border bg-background p-2" value={kind} disabled={busy !== null}
                onChange={(event) => { setKind(event.target.value as DraftKind); setError(null); }}>
                <option value="memory">Memory fact</option>
                <option value="soul">Agent soul improvement</option>
                <option value="skill">Skill improvement</option>
              </select>
            </label>
            {kind === "memory" ? (
              <form className="flex flex-col gap-3" onSubmit={(event) => {
                event.preventDefault();
                if (busy !== null || !text.trim()) return;
                setError(null);
                void run("propose", async () => {
                  await api.memory.suggestions.propose({ text, sourceRef: source });
                  setQueued(true);
                });
              }}>
                <TextArea aria-label="Proposed fact" value={text} maxLength={2000}
                  onChange={(event) => setText(event.target.value)} />
                <Button size="orbit" type="submit" disabled={busy !== null || !text.trim()}>Queue for review</Button>
              </form>
            ) : (
              <ImprovementDraftFields key={kind} kind={kind} busy={busy !== null} onSubmit={(target, expectedText, updatedText, why) => {
                setError(null);
                void run("propose", async () => {
                  await api.improvements.propose({ kind, target, expectedText, text: updatedText, why, sourceRef: source });
                  setQueued(true);
                });
              }} />
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

function ImprovementDraftFields({ kind, busy, onSubmit }: {
  readonly kind: ImprovementKind;
  readonly busy: boolean;
  readonly onSubmit: (id: string, original: string, text: string, why: string) => void;
}) {
  const api = useOrbitApi();
  const query = useOrbitQuery(kind === "soul" ? ["agents"] : ["skills"], useCallback(async (client: typeof api) =>
    kind === "soul"
      ? (await client.agents.list()).map((agent) => ({ id: agent.id, name: agent.name, text: agent.soul }))
      : (await client.skills.list()).filter((skill) => skill.source === "own" && !skill.readOnly)
          .map((skill) => ({ id: skill.id, name: skill.name, text: skill.body })),
  [kind]));
  const [selection, setSelection] = useState<{ id: string; original: string } | null>(null);
  const [text, setText] = useState("");
  const [why, setWhy] = useState("");
  if (query.status === "loading") return <p role="status">Loading targets…</p>;
  if (query.status === "error") return <ErrorLine>{query.error.message}</ErrorLine>;
  if (query.data.length === 0) return <p className="text-sm text-muted-foreground">No editable {kind === "soul" ? "agent souls" : "skills"}.</p>;
  return (
    <form className="flex flex-col gap-3" onSubmit={(event) => {
      event.preventDefault();
      if (selection && !busy && why.trim() && text !== selection.original) onSubmit(selection.id, selection.original, text, why);
    }}>
      <label className="flex flex-col gap-1 text-sm">
        Target
        <select className="rounded-md border border-border bg-background p-2" value={selection?.id ?? ""} disabled={busy}
          onChange={(event) => {
            const target = query.data.find((item) => item.id === event.target.value);
            setSelection(target ? { id: target.id, original: target.text } : null);
            setText(target?.text ?? "");
          }}>
          <option value="">Choose a target</option>
          {query.data.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      {selection && (
        <>
          <TextArea aria-label="Proposed text" value={text} onChange={(event) => setText(event.target.value)} />
          <TextInput aria-label="Reason for the change" placeholder="Reason for the change" maxLength={1000}
            value={why} onChange={(event) => setWhy(event.target.value)} />
          <Button size="orbit" type="submit" disabled={busy || !why.trim() || text === selection.original}>Queue for review</Button>
        </>
      )}
    </form>
  );
}
