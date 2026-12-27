import {macDesktop} from "../../lib/macDefaults";
import { useState } from "react";

import { Chip, Mono } from "../ui";
import { backlinksOf, KIND_LABEL, linksOf, type GraphModel, type GraphNode } from "./brainModel";
import { ConfirmButton, Field, TextArea, TextInput } from "./controls";
import { Button } from "../../components/ui/button";
import { Markdown } from "./Markdown";
import { formatDate } from "./time";

function LinkList({
  title,
  nodes,
  onSelect,
}: {
  readonly title: string;
  readonly nodes: ReadonlyArray<GraphNode>;
  readonly onSelect: (id: string) => void;
}) {
  if(macDesktop && !nodes.length) return null;
  return (
    <section aria-label={title}>
      <h4 className="mb-1.5 text-[length:var(--orbit-text-caption)] font-medium text-[var(--orbit-fg-2)]">
        {title} <span className="tabular-nums">· {nodes.length}</span>
      </h4>
      {nodes.length === 0 ? (
        <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-3)]">None.</p>
      ) : (
        <ul className="flex flex-col">
          {nodes.map((node) => (
            <li key={node.id}>
              <button
                type="button"
                onClick={() => onSelect(node.id)}
                className="flex w-full cursor-pointer items-center gap-2 rounded-sm py-1 text-left text-[length:var(--orbit-text-body)] outline-none hover:text-[var(--orbit-live)] focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)]"
              >
                <span className="min-w-0 flex-1 truncate">{node.title}</span>
                {node.kind === "ghost" ? <Chip>not written</Chip> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export interface NotePanelProps {
  readonly node: GraphNode;
  readonly model: GraphModel;
  readonly busy: boolean;
  readonly onSelect: (id: string) => void;
  /** Saves a note and resolves with its id. */
  readonly onSave: (input: { readonly id?: string;readonly base?:[string,string]; readonly title: string; readonly body: string }) => Promise<string | undefined>;
  readonly onDelete: (id: string) => void;
}

/** The selected node: a preview of the text, its links and backlinks, and editing for notes. */
export function NotePanel({ node, model, busy, onSelect, onSave, onDelete }: NotePanelProps) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(node.title);
  const [base,setBase]=useState<[string,string]>([node.title,node.body]);
  const [body, setBody] = useState(node.body);
  // Keep the stored markdown intact. Only skip an exact duplicate heading in the reader.
  const first = node.body.trimStart().split("\n",1)[0] ?? "";
  const rest = node.body.trimStart().slice(first.length).trimStart();
  const readingBody = macDesktop && rest && first.replace(/^#{1,6}\s+/, "").trim()===node.title.trim() ? rest : node.body;
  const ghost = node.kind === "ghost";
  const editable = node.kind === "note";
  const follow = (linkTitle: string) => {
    const target = [...model.byId.values()].find((candidate) => candidate.title.toLowerCase() === linkTitle.toLowerCase());
    if (target) onSelect(target.id);
  };

  return (
    <aside aria-label={`Note: ${node.title}`} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Chip>{KIND_LABEL[node.kind]}</Chip>
          {node.updatedAt ? <Mono>{`Changed ${formatDate(node.updatedAt)}`}</Mono> : null}
        </div>
        {editing ? null : (
          <h3 className="break-words text-[length:var(--orbit-text-reading)] font-semibold">{node.title}</h3>
        )}
      </div>

      {editing ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            const savedId = await onSave({ id: node.id, title, body, base });
            if (savedId) setEditing(false);
          }}
        >
          <Field label="Title">{(id) => <TextInput id={id} value={title} onChange={(event) => setTitle(event.target.value)} />}</Field>
          <Field label="Text" hint="Write [[Another note]] to link to it.">
            {(id) => <TextArea id={id} value={body} onChange={(event) => setBody(event.target.value)} className="min-h-40" />}
          </Field>
          <div className="flex gap-2">
            <Button size="orbit" type="submit" variant="default" disabled={busy || title.trim() === ""}>
              Save
            </Button>
            <Button size="orbit" variant="outline"
              onClick={() => {
                setTitle(node.title);
                setBody(node.body);
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : ghost ? (
        <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
          Other notes link here, but this note does not exist yet.
        </p>
      ) : node.body.trim() === "" ? (
        <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-3)]">This note is empty.</p>
      ) : (
        <Markdown source={readingBody} onLink={follow} />
      )}

      {!editing && node.kind === "fact" ? (
        <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
          Orbit mirrors this fact from its memory. Change or forget it on the Memory page.
        </p>
      ) : null}
      {!editing && node.kind === "source" ? (
        <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
          This file comes from a source folder. Change it there.
        </p>
      ) : null}

      {editing ? null : (
        <div className="flex flex-wrap gap-2">
          {ghost ? (
            <Button size="orbit"
              variant="default"
              disabled={busy}
              onClick={async () => {
                const savedId = await onSave({ title: node.title, body: "" });
                if (savedId) onSelect(savedId);
              }}
            >
              Write this note
            </Button>
          ) : null}
          {editable ? <Button size="orbit" variant="outline" onClick={() => {setTitle(node.title);setBody(node.body);setBase([node.title,node.body]);setEditing(true)}}>Edit</Button> : null}
          {editable ? (
            <ConfirmButton label="Delete" confirmLabel="Delete note" disabled={busy} onConfirm={() => onDelete(node.id)} />
          ) : null}
        </div>
      )}

      <LinkList title="Links to" nodes={linksOf(model, node.id)} onSelect={onSelect} />
      <LinkList title="Linked from" nodes={backlinksOf(model, node.id)} onSelect={onSelect} />
    </aside>
  );
}
