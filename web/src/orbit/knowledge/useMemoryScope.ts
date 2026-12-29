// One part of the memory graph at a time: all folders, one folder, or one note with its links.
import { useMemo, useState } from "react";

import type { RagHit } from "../api";
import type { GraphEdge, GraphKind, GraphModel, GraphNode } from "./brainModel";
import {
  buildFolderTree,
  byName,
  folderPath,
  groupNotes,
  mergeLines,
  readingOrder,
  SMALL_LIBRARY,
  type Folder,
  type FolderDot,
  type FolderGroups,
  type FolderTree,
} from "./folderGroups";
import { findGroups, GROUP_COLORS, NAMED_DOTS, numberGroups, plainName, type Islands } from "./mapGroups";

const GROUP_KEY = "orbit.memory.folders";
/** The most linked notes to draw around one note. The note panel lists all of them. */
export const MAX_LINKED = 40;
const NO_FOLDERS: ReadonlyMap<string, FolderDot> = new Map();
const NONE: ReadonlySet<string> = new Set();

export interface NotePlace {
  readonly index: number;
  readonly total: number;
  readonly folder: string | null;
  readonly previous: string | null;
  readonly next: string | null;
}

export interface MemoryScope {
  /** Changes when the views must show another part. */
  readonly key: string;
  /** The dots and lines to draw. */
  readonly model: GraphModel;
  readonly folders: ReadonlyMap<string, FolderDot>;
  /** The colour number of each dot: its group of linked dots, or its folder when one note is open. */
  readonly colors: ReadonlyMap<string, number>;
  /** The folder of each colour when one note is open. */
  readonly colorNames: ReadonlyArray<string>;
  /** The folder islands, when the views show every note of a large library. */
  readonly islands: Islands | null;
  /** The open note, when the views show only this note and its links. */
  readonly center: string | null;
  readonly hits: ReadonlyArray<RagHit>;
  /** Null when the library is small or the owner turned folders off. */
  readonly groups: FolderGroups | null;
  /** The open folders, outer first. */
  readonly trail: ReadonlyArray<FolderDot>;
  readonly place: NotePlace | null;
  readonly open: (folderId: string | null) => void;
  readonly grouped: boolean;
  readonly setGrouped: ((grouped: boolean) => void) | undefined;
}

const strength = (edge: GraphEdge) => (edge.similarity ?? 0) + (edge.topic ? 0 : 2);

/** A note with the notes that it links to, the strongest links first. */
export function linkedIds(edges: ReadonlyArray<GraphEdge>, id: string): string[] {
  const linked = new Map<string, number>();
  for (const edge of edges) {
    if (edge.from !== id && edge.to !== id) continue;
    const other = edge.from === id ? edge.to : edge.from;
    linked.set(other, Math.max(linked.get(other) ?? 0, strength(edge)));
  }
  linked.delete(id);
  const nearest = [...linked].sort((a, b) => b[1] - a[1]).slice(0, MAX_LINKED);
  return [id, ...nearest.map(([other]) => other)];
}

/** Large folders share words by chance. The size of both folders takes this out. */
const folderLines = (
  edges: ReadonlyArray<GraphEdge>,
  dotOf: ReadonlyMap<string, string>,
  folders: ReadonlyMap<string, FolderDot>,
): GraphEdge[] =>
  mergeLines(edges, dotOf).map((edge) => {
    const size = (folders.get(edge.from)?.count ?? 1) * (folders.get(edge.to)?.count ?? 1);
    return { ...edge, weight: edge.weight! / Math.sqrt(size) };
  });

/** Every note stays with its folder, and linked folders have one colour. */
export function findIslands(
  tree: FolderTree,
  nodes: ReadonlyArray<GraphNode>,
  edges: ReadonlyArray<GraphEdge>,
): Islands | null {
  const { dots, dotOf, folders } = groupNotes(tree, nodes, NONE);
  if (dots.length > NAMED_DOTS) return null;
  const lines = folderLines(edges, dotOf, folders);
  const groups = findGroups(dots.map(({ id }) => id), lines);
  const members = new Map<string, string[]>(dots.map(({ id }) => [id, []]));
  for (const [id, dot] of dotOf) members.get(dot)!.push(id);
  return {
    list: dots.map(({ id }) => ({
      id,
      name: folders.has(id) ? plainName(folders.get(id)!.name) : null,
      group: groups.get(id),
      notes: members.get(id)!,
    })),
    lines,
  };
}

export function useMemoryScope({
  model,
  hiddenKinds,
  filtered,
  selectedId,
  ragHits,
}: {
  readonly model: GraphModel | null;
  readonly hiddenKinds: ReadonlySet<GraphKind>;
  readonly filtered: ReadonlySet<string> | null;
  readonly selectedId: string | null;
  readonly ragHits: ReadonlyArray<RagHit>;
}): MemoryScope | null {
  const [grouped, setGrouped] = useState(() => localStorage.getItem(GROUP_KEY) !== "off");
  /** The innermost open folder. The folders around it are open too. */
  const [openId, setOpenId] = useState<string | null>(null);

  const all = useMemo(
    () => model?.nodes.toSorted((a, b) => byName(a.title, b.title)) ?? [],
    [model],
  );
  const nodes = useMemo(
    () => all.filter((node) => !hiddenKinds.has(node.kind) && !filtered?.has(node.id)),
    [all, hiddenKinds, filtered],
  );
  const folderTree = useMemo(() => model && buildFolderTree(model), [model]);
  const tree = grouped ? folderTree : null;
  const groups = useMemo(() => {
    if (!tree) return null;
    const open = folderPath(tree, openId);
    return groupNotes(tree, nodes, open.length ? new Set(open) : NONE);
  }, [tree, nodes, openId]);

  // The folder of an open note opens too. Search matches open a folder only when they are all in it.
  const hitsKey = ragHits.map((hit) => hit.nodeId).join("\n");
  const [seen, setSeen] = useState({ selectedId: null as string | null, hits: "" });
  if (seen.selectedId !== selectedId || seen.hits !== hitsKey) {
    setSeen({ selectedId, hits: hitsKey });
    if (selectedId !== null) setOpenId(tree?.folderOf.get(selectedId)?.id ?? null);
    else if (seen.hits !== hitsKey) {
      const holders = new Set(ragHits.map(({ nodeId }) => tree?.folderOf.get(nodeId)?.id ?? null));
      if (holders.size === 1) setOpenId([...holders][0]!);
    }
  }

  const order = useMemo(
    () =>
      tree
        ? readingOrder(tree, nodes)
        : nodes.flatMap(({ id, kind }) => (kind === "ghost" ? [] : [id])),
    [tree, nodes],
  );
  const place = useMemo(() => {
    const at = selectedId === null ? -1 : order.indexOf(selectedId);
    if (at < 0) return null;
    const folder = tree?.folderOf.get(selectedId!);
    const near = tree ? order.filter((id) => tree.folderOf.get(id) === folder) : order;
    return {
      index: near.indexOf(selectedId!) + 1,
      total: near.length,
      folder: folder?.name ?? null,
      previous: order[at - 1] ?? null,
      next: order[at + 1] ?? null,
    };
  }, [order, selectedId, tree]);

  const shown = useMemo(() => {
    if (!model) return null;
    const visible = new Map<string, GraphNode>(nodes.map((node) => [node.id, node]));
    const inner = groups && [...groups.opened.keys()].at(-1);
    const isAlone = selectedId !== null && nodes.length > SMALL_LIBRARY && visible.has(selectedId);
    const ids = isAlone
      ? linkedIds(
          model.edges.filter((edge) => visible.has(edge.from) && visible.has(edge.to)),
          selectedId,
        )
      : inner
        ? groups.opened.get(inner)!
        : (groups?.top ?? nodes.map((node) => node.id));

    const folders = new Map<string, FolderDot>();
    const dots = ids.flatMap((id): GraphNode[] => {
      const node = visible.get(id);
      if (node) return [node];
      const folder = groups?.folders.get(id);
      if (!folder) return [];
      folders.set(id, folder);
      return [{ id, kind: "note", title: folder.title, body: "", updatedAt: null }];
    });
    const byId = new Map(dots.map((dot) => [dot.id, dot]));
    const dotOf = new Map<string, string>();
    for (const { id } of nodes) {
      const dot = isAlone ? id : (groups?.dotOf.get(id) ?? id);
      if (byId.has(dot)) dotOf.set(id, dot);
    }
    const lines = folderLines(model.edges, dotOf, folders);
    const islands =
      !isAlone && !groups && folderTree && dots.length > NAMED_DOTS
        ? findIslands(folderTree, nodes, model.edges)
        : null;
    let colors: ReadonlyMap<string, number> = new Map();
    let colorNames: string[] = [];
    if (isAlone && tree) {
      const holders = new Map<Folder, string[]>();
      for (const { id } of dots) {
        const folder = tree.folderOf.get(id)!;
        holders.set(folder, [...(holders.get(folder) ?? []), id]);
      }
      colors = numberGroups([...holders.values()], 1);
      colorNames = [...holders].toSorted((a, b) => b[1].length - a[1].length).map(([{ name }]) => plainName(name)).slice(0, GROUP_COLORS.dark.length);
    } else if (!isAlone && dots.length <= NAMED_DOTS) {
      colors = findGroups(dots.map(({ id }) => id), lines);
    } else if (islands) {
      colors = new Map(
        islands.list.flatMap(({ group, notes }) =>
          group === undefined ? [] : notes.map((id) => [id, group] as const),
        ),
      );
    }
    return {
      islands,
      colors,
      colorNames,
      key: isAlone ? `note:${selectedId}` : (inner ?? "all"),
      model: { nodes: dots, edges: lines, byId },
      folders: folders.size ? folders : NO_FOLDERS,
      center: isAlone ? selectedId : null,
      dotOf,
    };
  }, [model, nodes, groups, tree, folderTree, selectedId]);

  const hits = useMemo(
    () => ragHits.map((hit) => ({ ...hit, nodeId: shown?.dotOf.get(hit.nodeId) ?? hit.nodeId })),
    [ragHits, shown],
  );
  if (!shown) return null;
  return {
    key: shown.key,
    model: shown.model,
    folders: shown.folders,
    islands: shown.islands,
    center: shown.center,
    colors: shown.colors,
    colorNames: shown.colorNames,
    hits,
    groups,
    trail: groups ? [...groups.opened.keys()].map((id) => groups.folders.get(id)!) : [],
    place,
    open: setOpenId,
    grouped,
    setGrouped: folderTree
      ? (next) => {
          setGrouped(next);
          localStorage.setItem(GROUP_KEY, next ? "on" : "off");
        }
      : undefined,
  };
}
