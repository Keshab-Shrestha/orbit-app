// One dot per folder for a large library of imported notes. Pure, so unit tests stay cheap.
import type { GraphEdge, GraphKind, GraphModel, GraphNode } from "./brainModel";

/** A library with this many notes or fewer always shows every note. */
export const SMALL_LIBRARY = 150;
/** A folder with fewer visible notes stays as single notes. */
export const MIN_FOLDER_NOTES = 6;
/** The map opens level after level until it shows this many folders. */
export const ENOUGH_FOLDERS = 12;
/** The most dots that folders can take on the first view. */
export const MAX_FIRST_DOTS = 200;

/** The folder for notes that did not come from a file. */
export const OWN_NOTES = "My notes";

const PREFIX = "Source · ";
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
export const byName = (a: string, b: string) => names.compare(a, b);

/** importChunks.ts keeps the last 400 characters of a path, less one half of a split character. */
const CUT_LENGTH = 399;

export interface Folder {
  readonly id: string;
  readonly name: string;
  readonly parent: Folder | null;
  readonly children: Folder[];
}
export interface FolderTree {
  readonly roots: ReadonlyArray<Folder>;
  readonly byId: ReadonlyMap<string, Folder>;
  /** The folder that directly holds a note. Every note has one. */
  readonly folderOf: ReadonlyMap<string, Folder>;
}
export interface MapDot {
  readonly id: string;
  readonly kind: GraphKind;
  readonly title: string;
}
export interface FolderDot extends MapDot {
  readonly name: string;
  readonly count: number;
}
export interface FolderGroups {
  readonly dots: ReadonlyArray<MapDot>;
  /** The dot that stands for each visible note: the note itself or its closed folder. */
  readonly dotOf: ReadonlyMap<string, string>;
  /** Visible folders, closed and open. */
  readonly folders: ReadonlyMap<string, FolderDot>;
  /** Open folders, outer first, with the ids that replace each one. */
  readonly opened: ReadonlyMap<string, ReadonlyArray<string>>;
  /** The ids of the first level. An open folder keeps its id here. */
  readonly top: ReadonlyArray<string>;
}

interface RawFolder {
  readonly name: string;
  readonly path: string;
  readonly parent: RawFolder | null;
  readonly children: Map<string, RawFolder>;
  notes: number;
}

function sourceFolders(body: string) {
  if (!body.startsWith(PREFIX)) return null;
  const end = body.indexOf("\n");
  const source = body.slice(PREFIX.length, end < 0 ? undefined : end).trimEnd();
  const parts = source.split("/").slice(0, -1);
  // The first part of a cut path can be half a name.
  const half = source.length >= CUT_LENGTH ? parts.shift() : undefined;
  const names = parts.filter(Boolean);
  return names.length ? { names, half } : null;
}

export function buildFolderTree(model: GraphModel): FolderTree | null {
  const notes = model.nodes.filter((node) => node.kind !== "ghost");
  if (notes.length <= SMALL_LIBRARY) return null;

  const root: RawFolder = { name: "", path: "folder:", parent: null, children: new Map(), notes: 0 };
  const all: RawFolder[] = [];
  const holder = new Map<string, RawFolder>();
  const add = (id: string, names: ReadonlyArray<string>, from: RawFolder) => {
    let at = from;
    for (const name of names) {
      let next = at.children.get(name);
      if (!next) {
        next = { name, path: `${at.path}/${name}`, parent: at, children: new Map(), notes: 0 };
        at.children.set(name, next);
        all.push(next);
      }
      at = next;
    }
    at.notes += 1;
    holder.set(id, at);
  };
  const cut: { id: string; names: string[]; half: string }[] = [];
  for (const { id, body } of notes) {
    const source = sourceFolders(body);
    if (!source) continue;
    if (source.half === undefined) add(id, source.names, root);
    else cut.push({ id, names: source.names, half: source.half });
  }
  // A cut path joins the one known folder that it can continue from. Longer paths go first.
  for (const { id, names, half } of cut.toSorted((a, b) => b.names.length - a.names.length)) {
    const matches = all.filter(
      (folder) => folder.name === names[0] && folder.parent!.name.endsWith(half),
    );
    add(id, names, matches.length === 1 ? matches[0]!.parent! : root);
  }
  if (holder.size < MIN_FOLDER_NOTES) return null;

  const byId = new Map<string, Folder>();
  const made = new Map<RawFolder, Folder>();
  // A folder that holds one folder and no notes adds a click and no information.
  // The outer name stays, because it is the one that differs from its neighbours.
  const compact = (raw: RawFolder, parent: Folder | null): Folder => {
    let inner = raw;
    while (!inner.notes && inner.children.size === 1) inner = [...inner.children.values()][0]!;
    const folder: Folder = { id: inner.path, name: raw.name, parent, children: [] };
    made.set(inner, folder);
    byId.set(folder.id, folder);
    const children = [...inner.children.values()].sort((a, b) => byName(a.name, b.name));
    for (const child of children) folder.children.push(compact(child, folder));
    return folder;
  };
  const roots = [...root.children.values()]
    .sort((a, b) => byName(a.name, b.name))
    .map((raw) => compact(raw, null));
  const folderOf = new Map([...holder].map(([id, raw]) => [id, made.get(raw)!]));

  // An unwritten note goes with the folder that mentions it, unless a note outside does too.
  // ponytail: the first folder wins. Use the shared parent if this puts one in a wrong place.
  const mentions = new Map<string, Folder | null>();
  for (const { from, to } of model.edges) {
    if (model.byId.get(to)?.kind !== "ghost") continue;
    const folder = folderOf.get(from) ?? null;
    if (!folder || !mentions.has(to)) mentions.set(to, folder);
  }
  for (const [id, folder] of mentions) if (folder) folderOf.set(id, folder);

  const own: Folder = { id: "folder:own", name: OWN_NOTES, parent: null, children: [] };
  byId.set(own.id, own);
  for (const { id } of model.nodes) if (!folderOf.has(id)) folderOf.set(id, own);
  return { roots: [own, ...roots], byId, folderOf };
}

/** The ids of a folder and of each folder around it, outer first. */
export function folderPath(tree: FolderTree | null, id: string | null): string[] {
  const path: string[] = [];
  for (let at = id ? tree?.byId.get(id) : null; at; at = at.parent) path.unshift(at.id);
  return path;
}

/** All written notes, folder after folder, in the same order as the folder list. */
export function readingOrder(tree: FolderTree, nodes: ReadonlyArray<GraphNode>): string[] {
  const own = new Map<Folder, string[]>();
  for (const { id, kind } of nodes) {
    const folder = tree.folderOf.get(id);
    if (!folder || kind === "ghost") continue;
    const list = own.get(folder);
    if (list) list.push(id);
    else own.set(folder, [id]);
  }
  const walk = (folder: Folder): string[] => [
    ...folder.children.flatMap(walk),
    ...(own.get(folder) ?? []),
  ];
  return tree.roots.flatMap(walk);
}

/** The dots to draw for the visible `nodes` when the folders in `open` are open. */
export function groupNotes(
  tree: FolderTree,
  nodes: ReadonlyArray<GraphNode>,
  open: ReadonlySet<string>,
): FolderGroups {
  const own = new Map<Folder, GraphNode[]>();
  const counts = new Map<Folder, number>();
  const dots: MapDot[] = [];
  const dotOf = new Map<string, string>();
  const folders = new Map<string, FolderDot>();
  const opened = new Map<string, string[]>();
  const top: string[] = [];

  const placeNote = (node: GraphNode, into: string[]) => {
    dots.push(node);
    dotOf.set(node.id, node.id);
    into.push(node.id);
  };
  for (const node of nodes) {
    const folder = tree.folderOf.get(node.id);
    if (!folder) {
      placeNote(node, top);
      continue;
    }
    const list = own.get(folder);
    if (list) list.push(node);
    else own.set(folder, [node]);
    if (node.kind === "ghost") continue;
    for (let at: Folder | null = folder; at; at = at.parent) counts.set(at, (counts.get(at) ?? 0) + 1);
  }
  const isGroup = (folder: Folder) => (counts.get(folder) ?? 0) >= MIN_FOLDER_NOTES;
  const notesIn = (folder: Folder): GraphNode[] => [
    ...(own.get(folder) ?? []),
    ...folder.children.flatMap(notesIn),
  ];
  const sizeOpen = (folder: Folder) =>
    folder.children.reduce(
      (sum, child) => sum + (isGroup(child) ? 1 : notesIn(child).length),
      own.get(folder)?.length ?? 0,
    );

  // A first view with two folders says little. Open whole levels while they fit, small ones first.
  const first = new Set<Folder>();
  let level = tree.roots.filter(isGroup);
  let used = level.length;
  for (let grew = true; grew && level.length < ENOUGH_FOLDERS; ) {
    grew = false;
    const sized = level.map((folder) => ({ folder, size: sizeOpen(folder) }));
    level = [];
    for (const { folder, size } of sized.sort((a, b) => a.size - b.size)) {
      if (folder.children.some(isGroup) && used - 1 + size <= MAX_FIRST_DOTS) {
        first.add(folder);
        used += size - 1;
        level.push(...folder.children.filter(isGroup));
        grew = true;
      } else level.push(folder);
    }
  }

  const placeInside = (folder: Folder, into: string[]) => {
    for (const child of folder.children) placeFolder(child, into);
    for (const node of own.get(folder) ?? []) placeNote(node, into);
  };
  const placeFolder = (folder: Folder, into: string[]) => {
    if (!isGroup(folder)) {
      for (const node of notesIn(folder)) placeNote(node, into);
      return;
    }
    if (first.has(folder)) {
      placeInside(folder, into);
      return;
    }
    const { id, name } = folder;
    const count = counts.get(folder)!;
    const short = name.length > 20 ? `${name.slice(0, 19)}…` : name;
    const dot: FolderDot = { id, kind: "note", title: `${short} · ${count}`, name, count };
    into.push(id);
    folders.set(id, dot);
    if (open.has(id)) {
      const members: string[] = [];
      opened.set(id, members);
      placeInside(folder, members);
      return;
    }
    dots.push(dot);
    for (const node of notesIn(folder)) dotOf.set(node.id, id);
  };
  for (const folder of tree.roots) placeFolder(folder, top);
  return { dots, dotOf, folders, opened, top };
}

const weakness = (edge: GraphEdge) =>
  edge.similarity ? 3 : edge.topic ? 2 : edge.resolved ? 0 : 1;

/** A link that the owner wrote counts more than a shared word. */
const WRITTEN = 3;

/** One line for each pair of dots. The strongest kind of link gives the line its look. */
export function mergeLines(
  edges: ReadonlyArray<GraphEdge>,
  dotOf: ReadonlyMap<string, string>,
): GraphEdge[] {
  const lines = new Map<string, GraphEdge>();
  for (const edge of edges) {
    const from = dotOf.get(edge.from);
    const to = dotOf.get(edge.to);
    if (from === undefined || to === undefined || from === to) continue;
    const key = from < to ? `${from}\n${to}` : `${to}\n${from}`;
    const known = lines.get(key);
    const weight = (known?.weight ?? 0) + (weakness(edge) < 2 ? WRITTEN : 1);
    const look = !known || weakness(edge) < weakness(known) ? { ...edge, from, to } : known;
    lines.set(key, { ...look, weight });
  }
  return [...lines.values()];
}
