import { PierreEntryIcon } from "~/components/chat/PierreEntryIcon";
import { useTheme } from "~/hooks/useTheme";
import { ChevronRight, Folder, FolderOpen } from "lucide-react";
import { useState } from "react";

import type { FileNode } from "../api";
import { Mono } from "../ui";
import { TextInput } from "./controls";
import { countFiles, filterTree, findFile } from "./tree";

function TreeRows({
  nodes,
  depth,
  forceOpen,
  selected,
  onSelect,
}: {
  readonly nodes: ReadonlyArray<FileNode>;
  readonly depth: number;
  readonly forceOpen: boolean;
  readonly selected: string | null;
  readonly onSelect: (path: string) => void;
}) {
  const {resolvedTheme} = useTheme();
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  return (
    <ul role={depth === 0 ? "tree" : "group"} className="orbit-files m-0 list-none p-0">
      {nodes.map((node) => {
        const isDir = node.kind === "dir";
        const open = isDir && (forceOpen || !closed.has(node.path));
        return (
          <li key={node.path} role="treeitem" aria-expanded={isDir ? open : undefined} aria-selected={selected === node.path}>
            <button
              type="button"
              onClick={() => {
                if (!isDir) return onSelect(node.path);
                setClosed((prev) => {
                  const next = new Set(prev);
                  if (next.has(node.path)) next.delete(node.path);
                  else next.add(node.path);
                  return next;
                });
              }}
              style={{ paddingLeft: 8 + depth * 14 }}
              className={`flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md pr-2 text-left text-[length:var(--orbit-text-body)] outline-none hover:bg-[var(--orbit-surface-2)] focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)] ${selected === node.path ? "bg-[var(--orbit-surface-2)]" : ""}`}
            >
              <span aria-hidden="true" className="w-3 shrink-0 text-[var(--orbit-fg-3)]">
                {isDir && <ChevronRight className={open ? "size-3 rotate-90 motion-safe:transition-transform" : "size-3 motion-safe:transition-transform"} />}
              </span>
              {isDir && open ? <FolderOpen aria-hidden className="size-3.5 shrink-0 text-primary" /> : isDir ? <Folder aria-hidden className="size-3.5 shrink-0 text-muted-foreground" /> : <PierreEntryIcon pathValue={node.path} kind="file" theme={resolvedTheme} />}
              <span className="truncate text-ui-sm">
                {node.name}
                {isDir ? "/" : ""}
              </span>
            </button>
            {isDir && open && node.children ? (
              <TreeRows nodes={node.children} depth={depth + 1} forceOpen={forceOpen} selected={selected} onSelect={onSelect} />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function WorkspaceFiles({ tree }: { readonly tree: ReadonlyArray<FileNode> }) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const shown = filterTree(tree, query);
  const file = selected ? findFile(tree, selected) : null;
  return (
    <div className="grid min-w-0 grid-cols-1 overflow-hidden rounded-(--surface-radius) border border-(--surface-border) md:grid-cols-[minmax(220px,300px)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-2 border-b border-border bg-card/90 p-2 md:border-r md:border-b-0">
        <TextInput aria-label="Filter files" placeholder="Filter files" value={query} onChange={(e) => setQuery(e.target.value)} />
        <p className="text-[length:var(--orbit-text-caption)] tabular-nums text-[var(--orbit-fg-3)]">
          {countFiles(shown)} of {countFiles(tree)} files
        </p>
        {shown.length === 0 ? (
          <p role="status" className="py-4 text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-3)]">
            No file matches &quot;{query}&quot;.
          </p>
        ) : (
          <TreeRows nodes={shown} depth={0} forceOpen={query.trim() !== ""} selected={selected} onSelect={setSelected} />
        )}
      </div>
      <div className="min-h-48 min-w-0 bg-background p-3">
        {file ? (
          <>
            <Mono className="mb-2 block break-all">{file.path}</Mono>
            <pre className="m-0 overflow-x-auto font-[family-name:var(--orbit-font-mono)] text-[length:var(--text-xs)] leading-5 whitespace-pre">
              {file.preview ?? "No preview for this file."}
            </pre>
          </>
        ) : (
          <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-3)]">Select a file to see it.</p>
        )}
      </div>
    </div>
  );
}
