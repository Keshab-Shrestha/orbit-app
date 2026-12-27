// Window-only, no IDs, transcripts, paths or payloads. Ignore requests already in flight.
const empty = { enabled: false, count: 0, problems: 0, ms: 0, repeat: 0 };
let stats = empty;
let generation = 0;
let last = "";
const listeners = new Set<() => void>();
export function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export const snapshot = () => stats;
function publish(next: typeof empty) {
  stats = next;
  for (const listener of listeners) listener();
}
export function collect(enabled: boolean) {
  generation++;
  last = "";
  publish({ ...empty, enabled });
  return enabled ? "Window counters started from zero." : "Counters cleared and disabled.";
}
export function sample(label: string) {
  const start = generation;
  if (!stats.enabled) return;
  return (ok: boolean, ms: number) => {
    if (start !== generation || !stats.enabled) return;
    publish({
      ...stats,
      count: stats.count + 1,
      repeat: stats.repeat + Number(last === label),
      problems: stats.problems + Number(!ok),
      ms: stats.ms + ms,
    });
    last = label;
  };
}
