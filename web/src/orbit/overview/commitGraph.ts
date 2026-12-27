import type { GitCommit } from "../api/overviewTypes";

// A lane tracks the next expected ancestor. Reuse an existing lane at a join.
export function commitGraph(log: readonly GitCommit[]) {
  let lanes: string[] = [];
  return log.map((commit) => {
    const before = lanes;
    const column = before.includes(commit.hash) ? before.indexOf(commit.hash) : before.length;
    lanes = before.filter((id) => id !== commit.hash);
    let insert = column;
    for (const parent of commit.parents ?? []) {
      if (!lanes.includes(parent)) lanes.splice(insert++, 0, parent);
    }
    const edges = lanes.map((id, to) => ({
      from: before.includes(id) ? before.indexOf(id) : column,
      to,
    }));
    for (const parent of commit.parents ?? []) {
      if (before.includes(parent)) edges.push({ from: column, to: lanes.indexOf(parent) });
    }
    return { commit, column, edges, incoming: before.length };
  });
}
