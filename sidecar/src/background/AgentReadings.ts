type Owner = { threadId: string | null; provider: string };
type Sample = Owner & { cpu: number; memory: number; count: number };
const roots = new Map<number, Owner>();
let snapshot: Sample[] = [];

export function registerProcess(pid: number, threadId: string | null, provider: string) {
  if (process.platform !== "darwin" || process.env.ORBIT_MODE !== "desktop" || !(pid > 0))
    return () => {};
  const owner = { threadId, provider };
  roots.set(pid, owner);
  return () => {
    if (roots.get(pid) === owner) roots.delete(pid);
  };
}

export function collectProcesses(
  rows: readonly { id: number; parent: number; cpu: number; rss: number; command: string }[],
  owned: ReadonlySet<number>,
) {
  const parents = new Map(rows.map((r) => [r.id, r.parent]));
  const groups = new Map<Owner, Sample>();
  for (const row of rows) {
    if (!owned.has(row.id) || row.command === "/bin/ps") continue;
    let parent: number | undefined = row.id;
    const seen = new Set<number>();
    while (parent && parent !== process.pid && !seen.has(parent)) {
      seen.add(parent);
      const owner = roots.get(parent);
      if (owner) {
        const sample = groups.get(owner) ?? { ...owner, cpu: 0, memory: 0, count: 0 };
        sample.cpu += row.cpu;
        sample.memory += row.rss;
        sample.count++;
        groups.set(owner, sample);
        break;
      }
      parent = parents.get(parent);
    }
  }
  snapshot = [...groups.values()];
}
export const processReadings = () => snapshot;
