// The tree layout is derived from J3 Code (https://github.com/jeremy-prt/j3-code), MIT.

export interface SubchatBranch {
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly collapsed: boolean;
  /** Depths whose line continues below this row, to a later sibling. */
  readonly rails: readonly number[];
  /** Every chat below this one, shown or hidden. */
  readonly descendants: readonly string[];
}

/** Puts each chat under its parent. A chat whose parent is not in the list stays at the top level. */
export function arrangeSubchats(
  keys: readonly string[],
  parentOf: ReadonlyMap<string, string>,
  closed: ReadonlySet<string>,
): Map<string, SubchatBranch> {
  const listed = new Set(keys);
  const children = new Map<string, string[]>();
  const roots: string[] = [];
  for (const key of keys) {
    const parent = parentOf.get(key);
    if (parent === undefined || parent === key || !listed.has(parent)) {
      roots.push(key);
      continue;
    }
    const siblings = children.get(parent);
    if (siblings) siblings.push(key);
    else children.set(parent, [key]);
  }
  const rows = new Map<string, SubchatBranch>();
  const visited = new Set<string>();
  const visit = (key: string, depth: number, hidden: boolean, rails: readonly number[]): string[] => {
    if (visited.has(key)) return [];
    visited.add(key);
    const collapsed = closed.has(key);
    const below = children.get(key) ?? [];
    const descendants: string[] = [];
    if (!hidden) rows.set(key, { depth, collapsed, rails, hasChildren: below.length > 0, descendants });
    for (const child of below) {
      const next = child === below.at(-1) ? rails : [...rails, depth + 1];
      const deeper = visit(child, depth + 1, hidden || collapsed, next);
      descendants.push(child, ...deeper);
    }
    return descendants;
  };
  for (const key of roots) visit(key, 0, false, []);
  // Parents that point at each other have no root.
  for (const key of keys) visit(key, 0, false, []);
  return rows;
}

/** The indent of a row, in pixels. Deep trees stop moving to the right. */
export const subchatIndent = (depth: number): number => Math.min(depth * 16, 64);
