import { useState } from "react";

import type { DiffHunk, DiffLine, FileChange } from "../api";
import { Mono } from "../ui";

const SIGN: Record<DiffLine["kind"], string> = { add: "+", del: "-", ctx: " " };
const WORD: Record<FileChange["status"], string> = { modified: "Modified", added: "Added", deleted: "Deleted" };

const LINE_BG: Record<DiffLine["kind"], string> = {
  add: "bg-[color-mix(in_srgb,var(--orbit-success)_16%,transparent)]",
  del: "bg-[color-mix(in_srgb,var(--orbit-danger)_16%,transparent)]",
  ctx: "",
};

function Hunk({ hunk, defaultOpen }: { readonly hunk: DiffHunk; readonly defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-t border-[var(--orbit-border)] first:border-t-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((on) => !on)}
        className="flex w-full cursor-pointer items-center gap-2 bg-[var(--orbit-surface-2)] px-3 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--orbit-fg)]"
      >
        <span aria-hidden="true" className="w-3 text-[var(--orbit-fg-3)]">
          {open ? "▾" : "▸"}
        </span>
        <Mono className="min-w-0 truncate">{hunk.header}</Mono>
        <span className="ml-auto text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
          {open ? "Collapse" : `Expand (${hunk.lines.length} lines)`}
        </span>
      </button>
      {open ? (
        <table className="w-full border-collapse font-[family-name:var(--orbit-font-mono)] text-[length:var(--text-xs)] leading-5">
          <tbody>
            {hunk.lines.map((line, index) => (
              <tr key={index} className={LINE_BG[line.kind]} data-kind={line.kind}>
                <td className="w-10 select-none px-2 text-right tabular-nums text-[var(--orbit-fg-3)]">{line.oldNo ?? ""}</td>
                <td className="w-10 select-none px-2 text-right tabular-nums text-[var(--orbit-fg-3)]">{line.newNo ?? ""}</td>
                <td className="w-4 select-none text-center" aria-label={line.kind === "add" ? "added" : line.kind === "del" ? "removed" : "unchanged"}>
                  {SIGN[line.kind]}
                </td>
                <td className="whitespace-pre pr-3">{line.text}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}

export function WorkspaceChanges({ changes,people }: { readonly changes: ReadonlyArray<FileChange>;people?:ReadonlyMap<string,Set<string>> }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const current = changes.find((c) => c.path === chosen) ?? changes[0] ?? null;
  if (!current) {
    return (
      <p role="status" className="py-8 text-center text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-3)]">
        No changes. The working tree is clean.
      </p>
    );
  }
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(220px,300px)_1fr]">
      <ul aria-label="Changed files" className="m-0 flex list-none flex-col gap-1 p-0">
        {changes.map((change) => (
          <li key={change.path}>
            <button
              type="button"
              aria-current={change.path === current.path}
              onClick={() => setChosen(change.path)}
              className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-[var(--orbit-radius-md)] border px-2.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)] ${change.path === current.path ? "border-[var(--orbit-border-hover)] bg-[var(--orbit-surface-2)]" : "border-transparent hover:bg-[var(--orbit-surface-2)]"}`}
            >
              <span className="truncate font-[family-name:var(--orbit-font-mono)] text-[length:var(--text-xs)]" title={change.path}>
                {change.path}
              </span>
              {people?.get(change.path)?.size?<span className="text-xs text-[var(--bt-accent)]">Observed edits · {[...people.get(change.path)!].join(", ")}</span>:null}
              <span className="flex gap-2 text-[length:var(--orbit-text-caption)] tabular-nums text-[var(--orbit-fg-3)]">
                {WORD[change.status]}
                <span className="text-[var(--orbit-success)]">+{change.additions}</span>
                <span className="text-[var(--orbit-danger)]">-{change.deletions}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="min-w-0 overflow-hidden rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)]" aria-label={`Diff of ${current.path}`} role="region">
        <div className="border-b border-[var(--orbit-border)] px-3 py-1.5">
          <Mono className="break-all">{current.path}</Mono>
        </div>
        <div className="overflow-x-auto">
          {!current.hunks.length&&<p className="p-3 text-xs">No text preview available. Review the file locally.</p>}
          {current.hunks.map((hunk, index) => (
            <Hunk key={`${current.path}:${hunk.id}`} hunk={hunk} defaultOpen={index === 0 || hunk.lines.some((l) => l.kind !== "ctx")} />
          ))}
        </div>
      </div>
    </div>
  );
}
