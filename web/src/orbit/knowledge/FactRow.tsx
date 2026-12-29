import {Inspect} from "../ui/ReviewPanel";
import { PencilIcon } from "lucide-react";
import { useState } from "react";

import type { MemoryFact } from "../api";
import { Chip } from "../ui";
import { ConfirmButton, TextArea } from "./controls";
import { Button } from "../../components/ui/button";
import { LONG_TEXT } from "./memoryModel";
import { SuggestionOrigin } from "./SuggestionOrigin";
import { formatDate } from "./time";

/** One kept fact or note: text, source, date. Edit in place. Forget asks twice. */
export function FactRow({
  fact,
  tools,
  busy,
  onEdit,
  onForget,
}: {
  readonly fact: MemoryFact;
  readonly tools?:React.ReactNode;
  readonly busy: boolean;
  readonly onEdit: (id: string, text: string) => Promise<unknown>;
  readonly onForget: (id: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(fact.text);
  const [open, setOpen] = useState(false);
  const long = fact.text.length > LONG_TEXT;

  if (editing) {
    return (
      <li className="flex flex-col gap-2 py-3">
        <TextArea
          aria-label="Text of the fact"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          maxLength={2000}
          autoFocus
        />
        <div className="flex gap-2">
          <Button size="orbit"
            variant="default"
            disabled={busy || draft.trim() === "" || draft.trim() === fact.text}
            onClick={async () => {
              await onEdit(fact.id, draft);
              setEditing(false);
            }}
          >
            Save
          </Button>
          <Button size="orbit" variant="outline"
            onClick={() => {
              setDraft(fact.text);
              setEditing(false);
            }}
          >
            Cancel
          </Button>
        </div>
      </li>
    );
  }
  return (
    <li className="orbit-memory-record flex flex-col gap-1 py-2.5">
      <p
        className={`break-words text-[length:var(--orbit-text-body)] leading-5 ${long && !open ? "line-clamp-2" : ""}`}
      >
        {fact.text}
      </p>
      {long ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="w-fit cursor-pointer rounded-sm text-[length:var(--orbit-text-caption)] text-[var(--orbit-live)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)]"
        >
          {open ? "Show less" : "Show all"}
        </button>
      ) : null}
      <div className="flex min-w-0 items-center gap-2 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
        {fact.kind === "note" ? <Chip>Note</Chip> : <span className="sr-only">Fact</span>}
        <div className="min-w-0 truncate" title={fact.source}>
          {fact.sourceRef ? <SuggestionOrigin source={fact.sourceRef} /> : fact.source}
        </div>
        <time dateTime={fact.createdAt} className="shrink-0 tabular-nums">{formatDate(fact.createdAt)}</time>
        <span className="orbit-memory-actions">
          {tools}
          <Inspect area="memory" id={fact.id} compact/>
          <Button size="icon-xs" variant="ghost" title="Edit" onClick={() => setEditing(true)} aria-label={`Edit: ${fact.text.slice(0, 40)}`}>
            <PencilIcon aria-hidden />
          </Button>
          <ConfirmButton
            label="Forget"
            confirmLabel="Forget it"
            variant="ghost"
            disabled={busy}
            onConfirm={() => onForget(fact.id)}
          />
        </span>
      </div>
    </li>
  );
}
