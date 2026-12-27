type Row = { key: string; parentKey?: string | undefined; priority: number };

// Follow reported ownership only. An incomplete inventory can arrive mid-refresh.
export function processTree<T extends Row>(rows: readonly T[], root: string) {
  const children = new Map<string, T[]>();
  const byKey = new Map(rows.map(row => [row.key, row]));
  for (const row of rows) {
    if (!row.parentKey) continue;
    const group = children.get(row.parentKey) ?? [];
    group.push(row);
    children.set(row.parentKey, group);
  }
  const result: T[] = [];
  const depth = new Map<string, number>();
  const pending: [string,number][] = [[root, 0]];
  while (pending.length) {
    const [key, level] = pending.pop()!;
    if (depth.has(key)) continue;
    depth.set(key, level);
    const row = byKey.get(key);
    if (row) result.push(row);
    for (const child of (children.get(key) ?? []).sort((a,b)=>a.priority-b.priority).reverse())
      pending.push([child.key, level+1]);
  }
  return { rows: result, depth };
}
