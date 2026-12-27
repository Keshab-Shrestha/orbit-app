import type { FileNode } from "../api";

/**
 * Keeps the files whose name has `query` in it, and the folders on the way to them.
 * A folder whose own name matches stays with all its children. Blank query keeps everything.
 */
export function filterTree(nodes: ReadonlyArray<FileNode>, query: string): ReadonlyArray<FileNode> {
  const needle = query.trim().toLowerCase();
  if (needle === "") return nodes;
  const keep = (node: FileNode): FileNode | null => {
    if (node.name.toLowerCase().includes(needle)) return node;
    if (node.kind === "file") return null;
    const children = (node.children ?? []).map(keep).filter((c): c is FileNode => c !== null);
    return children.length > 0 ? { ...node, children } : null;
  };
  return nodes.map(keep).filter((node): node is FileNode => node !== null);
}

/** Finds a file by path. */
export function findFile(nodes: ReadonlyArray<FileNode>, path: string): FileNode | null {
  for (const node of nodes) {
    if (node.path === path) return node;
    const inner = node.children ? findFile(node.children, path) : null;
    if (inner) return inner;
  }
  return null;
}

/** Number of files under the nodes. */
export function countFiles(nodes: ReadonlyArray<FileNode>): number {
  return nodes.reduce(
    (sum, node) => sum + (node.kind === "file" ? 1 : countFiles(node.children ?? [])),
    0,
  );
}
