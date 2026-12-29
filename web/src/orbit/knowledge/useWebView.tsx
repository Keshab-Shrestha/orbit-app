// What the 2D map and the 3D orb both know about the memory web: the dots, their light and their words.
import { Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import type { RagHit } from "../api";
import { KIND_LABEL, type GraphKind, type GraphModel } from "./brainModel";
import type { FolderTree } from "./folderGroups";
import { GroupKey } from "./GroupKey";
import { notesLabel } from "./MemoryMap";
import { buildWeb, LINE, litWith } from "./webModel";

export interface WebProps {
  /** Every note. The filters only hide dots, so the others keep their places. */
  readonly model: GraphModel;
  readonly tree: FolderTree;
  /** The real names of folders that have a code as their name. */
  readonly courses: ReadonlyMap<string, string>;
  readonly filtered: ReadonlySet<string> | null;
  readonly hiddenKinds: ReadonlySet<GraphKind>;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  /** The open folder. Its star, notes and links light up. */
  readonly openId: string | null;
  /** Opens or closes a folder. Null closes the open note and the open folder. */
  readonly onOpen: (id: string | null) => void;
  readonly ragHits: ReadonlyArray<RagHit>;
}

/** The pointer rests on a note for this time before the note lights up. The web does not flash while the pointer crosses it. */
const REST = 90;
const FADE = 0.28;

export type WebLight = { readonly own: Uint8Array; readonly lit: Uint8Array } | null;
export interface WebDim {
  readonly now: number;
  readonly light: WebLight;
  readonly active: number;
}
/** One step of the dimming. The last dots stay bright while the others come back. */
export function nextDim(last: WebDim, light: WebLight, active: number, still: boolean): WebDim & { readonly isDone: boolean } {
  const goal = light ? 1 : 0;
  const now = still || Math.abs(goal - last.now) < 0.03 ? goal : last.now + (goal - last.now) * FADE;
  return { now, light: light ?? (now ? last.light : null), active: light ? active : now ? last.active : -1, isDone: now === goal };
}

export function useWebView({ model, tree, courses, filtered, hiddenKinds, selectedId, onSelect, openId, onOpen, ragHits }: WebProps, showTopics: boolean) {
  const [hovered, setHovered] = useState(-1);
  const web = useMemo(() => buildWeb(model, tree, courses), [model, tree, courses]);
  const titles = useMemo(() => [...model.nodes.map(({ title }) => title), ...web.stars.map(({ name }) => name)], [model, web]);
  const isGhost = useMemo(() => Uint8Array.from(web.ids, (_, i) => Number(model.nodes[i]?.kind === "ghost")), [model, web]);
  const isHidden = useMemo(() => {
    const hidden = new Uint8Array(web.ids.length).fill(1);
    model.nodes.forEach(({ id, kind }, i) => {
      if (hiddenKinds.has(kind) || filtered?.has(id)) return;
      // A star shows while one of its notes shows.
      for (let at = i; at >= 0; at = web.holder[at]!) hidden[at] = 0;
    });
    return hidden;
  }, [web, model, hiddenKinds, filtered]);
  const shownDots = useMemo(() => web.ids.flatMap((_, i) => (isHidden[i] ? [] : [i])), [web, isHidden]);
  const counts = useMemo(() => {
    const notes = shownDots.filter((i) => i < web.notes && !isGhost[i]).length;
    const folders = shownDots.filter((i) => web.stars[i - web.notes]?.isSmall === false).length;
    let links = 0;
    for (let i = 0; i < web.from.length; i++)
      if (web.kind[i] !== LINE.star && !isHidden[web.from[i]!] && !isHidden[web.to[i]!] && (showTopics || web.kind[i] !== LINE.found)) links++;
    return { notes, folders, links };
  }, [web, shownDots, isHidden, isGhost, showTopics]);
  const ranks = useMemo(() => {
    const map = new Map<number, number>();
    ragHits.forEach(({ nodeId }, i) => {
      const dot = web.indexOf.get(nodeId);
      if (dot !== undefined && !map.has(dot)) map.set(dot, i + 1);
    });
    return map;
  }, [ragHits, web]);

  const selected = web.indexOf.get(selectedId ?? "") ?? -1;
  const opened = web.indexOf.get(openId ?? "") ?? -1;
  const active = hovered >= 0 && !isHidden[hovered] ? hovered : selected >= 0 ? selected : opened;
  const light = useMemo(() => {
    if (active >= 0) return litWith(web, active);
    if (!ranks.size) return null;
    const lit = Uint8Array.from(web.ids, (_, i) => Number(ranks.has(i)));
    return { own: new Uint8Array(lit.length), lit };
  }, [web, active, ranks]);

  const rest = useRef(0);
  useEffect(() => () => clearTimeout(rest.current), []);
  /** A star lights up at once, and a note after a short rest. */
  const hover = (dot: number, isNow?: boolean) => {
    clearTimeout(rest.current);
    if (dot === hovered) return;
    if (isNow ?? dot >= web.notes) setHovered(dot);
    else rest.current = window.setTimeout(() => setHovered(dot), REST);
  };
  /** A click on a note opens it. A click on a star opens its folder, and a click on empty space closes everything. */
  const press = (dot: number) => {
    if (dot >= 0 && dot < web.notes) onSelect(web.ids[dot]!);
    else onOpen(web.ids[dot] ?? null);
  };

  const star = web.stars[hovered - web.notes];
  const note = hovered >= 0 && hovered < web.notes ? model.nodes[hovered] : undefined;
  const holder = web.stars[(web.home[hovered] ?? -1) - web.notes];
  const hint = (idle: string) => (
    <>
        {star ? (
          <span>
            <span className="font-medium text-[var(--orbit-fg)]">{star.name}</span>
            {star.code && ` · ${star.code}`} · {notesLabel(star.count)} · {star.id === openId && selected < 0 ? "Click to close" : "Click to open"}
          </span>
        ) : note ? (
          <span>
            <span className="font-medium text-[var(--orbit-fg)]">{note.title}</span> · {note.kind === "note" && holder ? holder.name : KIND_LABEL[note.kind]}
          </span>
        ) : (
          <span>{idle}</span>
        )}
        <GroupKey names={[]} />
        {ragHits.length > 0 && (
          <span className="inline-flex items-center gap-1 font-medium text-amber-800 dark:text-amber-300">
            <Sparkles className="size-3" />
            {ragHits.length} search {ragHits.length === 1 ? "match" : "matches"}
          </span>
        )}
    </>
  );
  const inWords = `${notesLabel(counts.notes)} in ${counts.folders} ${counts.folders === 1 ? "folder" : "folders"} and ${counts.links} ${counts.links === 1 ? "link" : "links"}`;
  return { web, titles, isGhost, isHidden, shownDots, ranks, selected, opened, active, light, hovered, hover, press, hint, inWords };
}
