type Observation = { time: number; kind: string; path: string; writing: boolean };
export function activityWindow<T extends Observation>(events: readonly T[], now: number) {
  const recent: T[] = [];
  const paths = new Set<string>();
  const shared = new Set<string>();
  for (const event of events) {
    if (event.time <= now - 600000 && event.kind !== "Reading" && event.kind !== "Editing")
      continue;
    recent.push(event);
    if (!event.writing) continue;
    if (paths.has(event.path)) shared.add(event.path);
    paths.add(event.path);
  }
  return { recent, paths, shared };
}
