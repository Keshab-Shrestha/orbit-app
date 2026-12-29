// The folder list, the path and the note stepper around the memory map and the memory orb.
import { ArrowLeft, ChevronLeft, ChevronRight, Folder, FolderOpen, PanelLeft } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";

import { macDesktop } from "../../lib/macDefaults";
import { IconButton } from "../ui";
import type { GraphModel } from "./brainModel";
import { notesLabel } from "./MemoryMap";
import type { MemoryScope, MemoryView, NotePlace } from "./useMemoryScope";

const LIST_KEY = "orbit.memory.list";
/** In less space than this, an open note leaves no room for the list beside the map. */
const CROWDED = 960;
/** The number of earlier views that Back remembers. */
const MOST_VIEWS = 50;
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

/** The folders with their notes. An open row keeps its row, so the keyboard focus stays in place. */
function FolderList({ model, scope, selectedId, onSelect }: Omit<MemoryFoldersProps, "children">) {
  const { groups } = scope;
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

  const toggle = (id: string) => {
    if (selectedId !== null) onSelect(null);
    scope.toggle(id);
  };
  // Folders come first. Single notes follow them.
  const rows = (ids: ReadonlyArray<string>, depth: number) => [
    ...ids.filter((id) => groups.folders.has(id)).map((id) => row(id, depth)),
    ...ids.filter((id) => !groups.folders.has(id)).map((id) => row(id, depth)),
  ];
  const row = (id: string, depth: number): ReactNode => {
    const folder = groups.folders.get(id);
    const items = groups.opened.get(id);
    const isOpen = items !== undefined;
    const title = folder?.name ?? model.byId.get(id)?.title ?? "";
    const course = scope.courses.get(id);
    return (
      <li key={id}>
        <button
          type="button"
          aria-expanded={folder && isOpen}
          aria-label={folder && `${title}${course ? `, ${course}` : ""}, ${notesLabel(folder.count)}`}
          aria-current={id === selectedId || undefined}
          title={course ? `${title} · ${course}` : title}
          onClick={() => (folder ? toggle(id) : onSelect(id))}
          style={{ paddingInlineStart: 8 + depth * 14 }}
          className={ROW}
        >
          {folder &&
            (isOpen ? (
              <FolderOpen aria-hidden="true" className="size-3.5 shrink-0" />
            ) : (
              <Folder aria-hidden="true" className="size-3.5 shrink-0" />
            ))}
          <span className="min-w-0 flex-1 truncate">
            {title}
            {course && <span className="ms-2 text-[var(--orbit-fg-3)]">{course}</span>}
          </span>
          {folder && <span className="tabular-nums">{folder.count}</span>}
        </button>
        {items && <ul>{rows(items, depth + 1)}</ul>}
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
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [isNarrow, setNarrow] = useState(false);
  useEffect(() => {
    if (!root) return;
    const observer = new ResizeObserver(() => setNarrow(root.clientWidth < CROWDED));
    observer.observe(root);
    return () => observer.disconnect();
  }, [root]);
  /** Shows the list over the map while a note is open in a narrow window. */
  const [isOver, setOver] = useState(false);
  const back = useBack(scope, onSelect);
  const [isListed, setListed] = useState(
    () => (localStorage.getItem(LIST_KEY) ?? (macDesktop ? "on" : "off")) === "on",
  );
  const { groups, trail } = scope;
  if (!groups) return <div className="min-w-0">{children}</div>;

  const go = (id: string | null) => {
    if (selectedId !== null) onSelect(null);
    scope.open(id);
  };
  const isCrowded = isNarrow && selectedId !== null;
  const isShown = isCrowded ? isOver : isListed;
  // With an open note, each folder of the path is a way back.
  const here = selectedId === null ? trail.length - 1 : trail.length;
  return (
    <div
      ref={setRoot}
      className="memory-explorer min-w-0"
      data-list={isShown ? (isCrowded ? "over" : "beside") : undefined}
      data-note={selectedId === null ? undefined : ""}
    >
      {children}
      <nav aria-label="Memory path" className="memory-path">
        <IconButton
          label={isShown ? "Hide the folder list" : "Show the folder list"}
          aria-expanded={isShown}
          onClick={() => {
            if (isCrowded) return setOver(!isOver);
            setListed(!isListed);
            localStorage.setItem(LIST_KEY, isListed ? "off" : "on");
          }}
        >
          <PanelLeft aria-hidden="true" />
        </IconButton>
        <IconButton label="Back to the previous view" disabled={!back} onClick={() => back?.()}>
          <ArrowLeft aria-hidden="true" />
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
      {isShown && <FolderList {...props} />}
    </div>
  );
}

/** Remembers each view, and gives a function that shows the one before. */
function useBack(scope: MemoryScope, onSelect: (id: string | null) => void): (() => void) | null {
  const key = JSON.stringify(scope.view);
  const [trace, setTrace] = useState({ key, view: scope.view, past: [] as ReadonlyArray<MemoryView> });
  if (trace.key !== key)
    setTrace({ key, view: scope.view, past: [...trace.past, trace.view].slice(-MOST_VIEWS) });
  const last = trace.past.at(-1);
  if (!last) return null;
  return () => {
    setTrace({ key: JSON.stringify(last), view: last, past: trace.past.slice(0, -1) });
    onSelect(last.selectedId);
    scope.show(last);
  };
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
