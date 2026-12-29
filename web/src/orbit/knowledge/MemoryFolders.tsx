// The folder list, the path and the note stepper around the memory map and the memory orb.
import { ChevronLeft, ChevronRight, Folder, FolderOpen, PanelLeft } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";

import { macDesktop } from "../../lib/macDefaults";
import { IconButton } from "../ui";
import type { GraphModel } from "./brainModel";
import { notesLabel } from "./MemoryMap";
import type { MemoryScope, NotePlace } from "./useMemoryScope";

const LIST_KEY = "orbit.memory.list";
const CRUMB =
  "max-w-40 cursor-pointer truncate rounded-md px-1.5 py-0.5 hover:bg-[var(--orbit-surface-2)] hover:text-[var(--orbit-fg)] focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)]";
const ROW =
  "flex w-full cursor-pointer items-center gap-2 rounded-md py-1 pe-2 text-left hover:bg-[var(--orbit-surface-2)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--orbit-fg)] aria-[current=true]:bg-[var(--orbit-surface-2)] aria-[current=true]:font-medium aria-[current=true]:text-[var(--orbit-fg)]";

interface MemoryFoldersProps {
  /** All notes, for the titles. */
  readonly model: GraphModel;
  readonly scope: MemoryScope;
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
  /** The map or the orb. */
  readonly children: ReactNode;
}

/** The folders as buttons. An open folder keeps its row, so the keyboard focus stays in place. */
function FolderList({ model, scope, selectedId, onSelect }: Omit<MemoryFoldersProps, "children">) {
  const { groups, trail } = scope;
  const list = useRef<HTMLElement>(null);
  useEffect(() => {
    // Only the list may scroll here, so this does not use scrollIntoView.
    const box = list.current;
    const row = box?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!box || !row) return;
    const gap = row.getBoundingClientRect().top - box.getBoundingClientRect().top;
    if (gap < 40 || gap > box.clientHeight - 60) box.scrollTop += gap - box.clientHeight / 3;
  }, [selectedId, groups]);
  if (!groups) return null;

  const toggle = (id: string, isOpen: boolean) => {
    if (selectedId !== null) onSelect(null);
    const outer = trail[trail.findIndex((folder) => folder.id === id) - 1];
    scope.open(isOpen ? (outer?.id ?? null) : id);
  };
  // Folders come first. Single notes follow them.
  const rows = (ids: ReadonlyArray<string>, depth: number) => [
    ...ids.filter((id) => groups.folders.has(id)).map((id) => row(id, depth)),
    ...ids.filter((id) => !groups.folders.has(id)).map((id) => row(id, depth)),
  ];
  const row = (id: string, depth: number): ReactNode => {
    const folder = groups.folders.get(id);
    const members = groups.opened.get(id);
    const title = folder?.name ?? model.byId.get(id)?.title;
    return (
      <li key={id}>
        <button
          type="button"
          aria-expanded={folder && members !== undefined}
          aria-label={folder && `${folder.name}, ${notesLabel(folder.count)}`}
          aria-current={id === selectedId || undefined}
          title={title}
          onClick={() => (folder ? toggle(id, members !== undefined) : onSelect(id))}
          style={{ paddingInlineStart: 8 + depth * 14 }}
          className={ROW}
        >
          {folder &&
            (members ? (
              <FolderOpen aria-hidden="true" className="size-3.5 shrink-0" />
            ) : (
              <Folder aria-hidden="true" className="size-3.5 shrink-0" />
            ))}
          <span className="min-w-0 flex-1 truncate">{title}</span>
          {folder && <span className="tabular-nums">{folder.count}</span>}
        </button>
        {members && <ul>{rows(members, depth + 1)}</ul>}
      </li>
    );
  };
  return (
    <nav ref={list} aria-label="Memory folders" className="memory-folders">
      <ul>{rows(groups.top, 0)}</ul>
    </nav>
  );
}

/** Puts the folder list and the path around the map or the orb. A small library shows only its notes. */
export function MemoryFolders({ children, ...props }: MemoryFoldersProps) {
  const { scope, selectedId, onSelect } = props;
  const [isListed, setListed] = useState(
    () => (localStorage.getItem(LIST_KEY) ?? (macDesktop ? "on" : "off")) === "on",
  );
  const { groups, trail } = scope;
  if (!groups) return <div className="min-w-0">{children}</div>;

  const go = (id: string | null) => {
    if (selectedId !== null) onSelect(null);
    scope.open(id);
  };
  // With an open note, each folder of the path is a way back.
  const here = selectedId === null ? trail.length - 1 : trail.length;
  return (
    <div
      className="memory-explorer min-w-0"
      data-list={isListed || undefined}
      data-note={selectedId === null ? undefined : ""}
    >
      {children}
      <nav aria-label="Memory path" className="memory-path">
        <IconButton
          label={isListed ? "Hide the folder list" : "Show the folder list"}
          aria-expanded={isListed}
          onClick={() => {
            setListed(!isListed);
            localStorage.setItem(LIST_KEY, isListed ? "off" : "on");
          }}
        >
          <PanelLeft aria-hidden="true" />
        </IconButton>
        <button type="button" className={CRUMB} onClick={() => go(null)}>
          All folders
        </button>
        {trail.map((folder, index) => (
          <Fragment key={folder.id}>
            <span aria-hidden="true">/</span>
            {index < here ? (
              <button type="button" className={CRUMB} onClick={() => go(folder.id)}>
                {folder.name}
              </button>
            ) : (
              <span
                aria-current="page"
                className="max-w-40 truncate px-1.5 font-medium text-[var(--orbit-fg)]"
              >
                {folder.name}
              </span>
            )}
          </Fragment>
        ))}
      </nav>
      {isListed && <FolderList {...props} />}
    </div>
  );
}

/** Goes through the notes one by one. The left and right arrow keys do the same. */
export function NoteStepper({
  place,
  onSelect,
}: {
  readonly place: NotePlace;
  readonly onSelect: (id: string) => void;
}) {
  const { previous, next } = place;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey) return;
      if (event.altKey || event.shiftKey) return;
      const id = event.key === "ArrowLeft" ? previous : event.key === "ArrowRight" ? next : null;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!id || target?.isContentEditable) return;
      if (target?.closest('input, textarea, select, [role="dialog"], [role="menu"]')) return;
      event.preventDefault();
      onSelect(id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previous, next, onSelect]);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-0.5 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
      <IconButton
        label="Previous note"
        disabled={!previous}
        onClick={() => previous && onSelect(previous)}
      >
        <ChevronLeft aria-hidden="true" />
      </IconButton>
      <IconButton label="Next note" disabled={!next} onClick={() => next && onSelect(next)}>
        <ChevronRight aria-hidden="true" />
      </IconButton>
      <span role="status" className="min-w-0 truncate px-1 tabular-nums">
        {place.index} of {place.total}
        {place.folder && ` · ${place.folder}`}
      </span>
    </div>
  );
}
