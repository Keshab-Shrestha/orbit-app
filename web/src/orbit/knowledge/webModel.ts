// Every note of a large library as one web, with a named star for each folder. Pure, so unit tests stay cheap.
import type { GraphModel, GraphNode } from "./brainModel";
import { groupNotes, type Folder, type FolderTree } from "./folderGroups";
import { findGroups, plainName } from "./mapGroups";

export const LINE = {
  /** The owner wrote this link. */
  written: 0,
  /** Two notes in different folders have the same name. */
  sameName: 1,
  /** Orbit found this link: a shared topic or a similar meaning. */
  found: 2,
  /** Holds a note at its star. */
  star: 3,
} as const;

/** A note without written links shows this many links that Orbit found. */
const MOST_FOUND = 2;
/** A folder inside a folder needs this many notes for its own small star. */
const LEAST_INSIDE = 2;

export interface WebStar {
  /** The id of the folder. */
  readonly id: string;
  readonly name: string;
  /** The folder name, when the star shows another name, such as the name of a course. */
  readonly code: string | null;
  readonly count: number;
  /** A small star stands for a folder inside a folder. */
  readonly isSmall: boolean;
}

/** The dots are numbers: first the notes, then the stars. */
export interface MemoryWebData {
  readonly ids: ReadonlyArray<string>;
  readonly indexOf: ReadonlyMap<string, number>;
  /** The number of notes. The first star has this number. */
  readonly notes: number;
  readonly stars: ReadonlyArray<WebStar>;
  /** The star that holds each dot, or -1. */
  readonly holder: Int32Array;
  /** The large star of each dot, or -1. A large star is its own. */
  readonly home: Int32Array;
  /** The colour number of each dot, or -1. */
  readonly group: Int16Array;
  readonly from: Uint32Array;
  readonly to: Uint32Array;
  readonly kind: Uint8Array;
  /** The lines of each dot, without the lines to a star. */
  readonly degree: Uint16Array;
  /** Two webs with the same key have the same layout. */
  readonly key: string;
}

/** The titles in the "Related" list of a note. */
export function relatedTitles(body: string): string[] {
  const list = /^#+[ \t]*(?:Related|See also)\b[^\n]*\n([\s\S]*?)(?=\n#|$(?![\s\S]))/im.exec(body)?.[1];
  if (!list) return [];
  return [...list.matchAll(/^[ \t]*[-*][ \t]+(.+)$/gm)].map(([, item]) =>
    item!.replace(/\[\[([^\]|#]+)[^\]]*\]\]/g, "$1").replace(/[[\]`*]/g, "").trim(),
  );
}

const CODE = /^([a-z]{2,6})[-_ ]?(\d{3})$/i;
/** Finds the name of a course that its own notes tell at least two times: "CS402: Computer Networks". */
export function courseName(folder: string, notes: ReadonlyArray<{ readonly title: string; readonly body: string }>): string | null {
  const code = CODE.exec(folder);
  if (!code) return null;
  const named = new RegExp(`\\b${code[1]}[ -]?${code[2]}[ \\t]*[:–—][ \\t]*([^\\n|*#\\[\\]()/]{3,80})`, "gi");
  const counts = new Map<string, number>();
  for (const { title, body } of notes)
    for (const [, text] of `${title}\n${body}`.matchAll(named)) {
      const name = text!.split(/ is an? |\. /)[0]!.trim();
      if (/^\p{Lu}/u.test(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  const [best] = [...counts].sort((a, b) => b[1] - a[1]);
  return best && best[1] >= 2 ? best[0] : null;
}

/** The course names of folders that have a course code as their name. */
export function courseNames(model: GraphModel, tree: FolderTree): ReadonlyMap<string, string> {
  const { folders, dotOf } = groupNotes(tree, model.nodes, new Set());
  const notes = new Map<string, GraphNode[]>();
  for (const node of model.nodes) {
    const folder = folders.get(dotOf.get(node.id)!);
    if (!folder || !CODE.test(folder.name)) continue;
    const list = notes.get(folder.id);
    if (list) list.push(node);
    else notes.set(folder.id, [node]);
  }
  return new Map(
    [...notes].flatMap(([id, list]) => {
      const name = courseName(folders.get(id)!.name, list);
      return name ? [[id, name] as const] : [];
    }),
  );
}

/** A short text that changes when a dot or a line changes (FNV-1a). */
function keyOf(ids: ReadonlyArray<string>, lines: ReadonlyArray<ArrayLike<number>>): string {
  let hash = 0x811c9dc5;
  const add = (value: number) => {
    hash = Math.imul(hash ^ value, 0x01000193);
  };
  for (const id of ids) for (let i = 0; i < id.length; i++) add(id.charCodeAt(i));
  for (const list of lines) for (let i = 0; i < list.length; i++) add(list[i]! + 1);
  return `${ids.length}:${lines[0]!.length}:${hash >>> 0}`;
}

/** "Kernel parameter" and "kernel-parameter" are the same name. */
const nameKey = (title: string) => title.trim().toLowerCase().replace(/[-_\s]+/g, " ");

export function buildWeb(model: GraphModel, tree: FolderTree, courses = courseNames(model, tree)): MemoryWebData {
  const { nodes } = model;
  const noteIndex = new Map(nodes.map(({ id }, i) => [id, i]));
  const { folders, dotOf } = groupNotes(tree, nodes, new Set());

  // The stars: one large star for each folder of the first view, one small star for each folder inside it.
  const held = new Map<Folder, number>();
  const largeOf = (node: GraphNode) => folders.get(dotOf.get(node.id)!);
  const inside = nodes.map((node) => {
    const path: Folder[] = [];
    const large = largeOf(node);
    if (!large) return path;
    for (let at: Folder | null | undefined = tree.folderOf.get(node.id); at; at = at.parent) {
      path.push(at);
      if (node.kind !== "ghost") held.set(at, (held.get(at) ?? 0) + 1);
      if (at.id === large.id) break;
    }
    return path;
  });
  const stars: WebStar[] = [];
  const starIndex = new Map<string, number>();
  const parentOf: number[] = [];
  const addStar = (star: WebStar, parent: number) => {
    starIndex.set(star.id, nodes.length + stars.length);
    stars.push(star);
    parentOf.push(parent);
  };
  for (const { id, name, count } of folders.values()) {
    const course = courses.get(id);
    addStar({ id, name: course ?? plainName(name), code: course ? name : null, count, isSmall: false }, -1);
  }
  const holder = new Int32Array(nodes.length).fill(-1);
  inside.forEach((path, i) => {
    let at = -1;
    for (const folder of path.toReversed()) {
      const count = held.get(folder) ?? 0;
      if (!starIndex.has(folder.id)) {
        if (count < LEAST_INSIDE) break;
        addStar({ id: folder.id, name: plainName(folder.name), code: null, count, isSmall: true }, at);
      }
      at = starIndex.get(folder.id)!;
    }
    holder[i] = at;
  });
  const holders = Int32Array.from([...holder, ...parentOf]);
  const total = holders.length;
  const home = holders.map((_, i) => {
    let at = i;
    while (holders[at]! >= 0) at = holders[at]!;
    return at >= nodes.length ? at : -1;
  });

  // The lines between notes. A link that the owner wrote wins.
  const lines = new Map<number, number>();
  const degree = new Uint16Array(total);
  const add = (a: number | undefined, b: number | undefined, kind: number) => {
    if (a === undefined || b === undefined || a === b) return;
    const key = Math.min(a, b) * total + Math.max(a, b);
    if (lines.has(key)) return;
    lines.set(key, kind);
    degree[a]! += 1;
    degree[b]! += 1;
  };
  const named = new Map<string, number[]>();
  nodes.forEach(({ title, kind }, i) => {
    if (kind === "ghost") return;
    const same = named.get(nameKey(title));
    if (same) same.push(i);
    else named.set(nameKey(title), [i]);
  });
  for (const edge of model.edges)
    if (!edge.topic) add(noteIndex.get(edge.from), noteIndex.get(edge.to), LINE.written);
  nodes.forEach(({ body }, i) => {
    for (const title of relatedTitles(body)) {
      const same = (named.get(nameKey(title)) ?? []).filter((other) => other !== i);
      // Many folders can have a note with this name. The note in the same folder is the one.
      add(i, same.find((other) => home[other] === home[i]) ?? same[0], LINE.written);
    }
  });
  const written = degree.slice();
  const found = new Uint8Array(total);
  const guesses = model.edges.flatMap((edge) => {
    const a = noteIndex.get(edge.from);
    const b = noteIndex.get(edge.to);
    return edge.topic && a !== undefined && b !== undefined ? [[a, b] as const] : [];
  });
  for (const [a, b] of guesses) {
    const wants = (i: number) => !written[i] && found[i]! < MOST_FOUND;
    if (!wants(a) && !wants(b)) continue;
    found[a]! += 1;
    found[b]! += 1;
    add(a, b, LINE.found);
  }
  // The lines between folders make one web of them.
  for (const same of named.values()) {
    const [first, ...others] = same;
    for (const other of others) if (home[other] !== home[first!]) add(first, other, LINE.sameName);
  }
  const leaves = new Uint8Array(total);
  for (const key of lines.keys()) {
    const a = Math.floor(key / total);
    const b = key % total;
    if (home[a] !== home[b]) leaves[a] = leaves[b] = 1;
  }
  for (const [a, b] of guesses) {
    if (home[a] === home[b] || leaves[a] || leaves[b]) continue;
    leaves[a] = leaves[b] = 1;
    add(a, b, LINE.found);
  }

  // The colours: folders that link to each other most.
  const between = new Map<number, number>();
  const count = (a: number, b: number, weight: number) => {
    const [x, y] = [home[a]!, home[b]!];
    if (x < 0 || y < 0 || x === y) return;
    const key = Math.min(x, y) * total + Math.max(x, y);
    between.set(key, (between.get(key) ?? 0) + weight);
  };
  for (const key of lines.keys()) count(Math.floor(key / total), key % total, 1);
  for (const [a, b] of guesses) count(a, b, 0.25);
  const large = stars.flatMap(({ isSmall }, i) => (isSmall ? [] : [String(nodes.length + i)]));
  const groups = findGroups(
    large,
    [...between].map(([key, weight]) => ({
      from: String(Math.floor(key / total)),
      to: String(key % total),
      resolved: true,
      weight,
    })),
  );

  const pairs = [...lines];
  for (let i = 0; i < total; i++) if (holders[i]! >= 0) pairs.push([i * total + holders[i]!, LINE.star]);
  const from = Uint32Array.from(pairs, ([key]) => Math.floor(key / total));
  const to = Uint32Array.from(pairs, ([key]) => key % total);
  const ids = [...nodes.map(({ id }) => id), ...stars.map(({ id }) => id)];
  return {
    ids,
    indexOf: new Map(ids.map((id, i) => [id, i])),
    notes: nodes.length,
    stars,
    holder: holders,
    home,
    group: Int16Array.from(home, (star) => (star < 0 ? -1 : (groups.get(String(star)) ?? -1))),
    from,
    to,
    kind: Uint8Array.from(pairs, ([, kind]) => kind),
    degree,
    key: keyOf(ids, [from, to]),
  };
}

/** The dots that light up with a dot: its links, or for a star all its notes and their links. */
export function litWith(web: MemoryWebData, active: number): { readonly own: Uint8Array; readonly lit: Uint8Array } {
  const own = new Uint8Array(web.ids.length);
  own[active] = 1;
  if (active >= web.notes)
    for (let i = 0; i < own.length; i++)
      for (let at = web.holder[i]!; at >= 0; at = web.holder[at]!) if (at === active) own[i] = 1;
  const lit = own.slice();
  for (let i = 0; i < web.from.length; i++) {
    const [a, b] = [web.from[i]!, web.to[i]!];
    if (own[a]) lit[b] = 1;
    if (own[b]) lit[a] = 1;
  }
  return { own, lit };
}
