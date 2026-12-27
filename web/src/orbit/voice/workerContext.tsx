import { useLayoutEffect, useSyncExternalStore } from "react";
import { useStatusLabel } from "./visibleStatus";

// Presentation only. Commands and approvals still belong to the mounted Activity owner.
type Context = { name: string; machine: string; status: string; controls: string };
let current: Context | null = null;
const listeners = new Set<() => void>();
function publish(next: Context | null) {
  current = next;
  for (const notify of listeners) notify();
}
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}
export function usePublishWorkerContext(input: Context | null) {
  const { name, machine, status, controls } = input ?? {};
  useLayoutEffect(() => {
    if (!name || !machine || !status || !controls) return;
    const value = { name, machine, status, controls };
    publish(value);
    return () => {
      if (current === value) publish(null);
    };
  }, [name, machine, status, controls]);
}
export const useWorkerContext = () =>
  useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );

export function WorkerContextCard() {
  const worker = useWorkerContext();
  const ref = useStatusLabel(worker ? "Worker · " + worker.status : "");
  if (!worker) return null;
  return (
    <section
      aria-label="Selected Activity worker"
      className="w-full min-w-0 rounded-xl border bg-muted/40 px-3 py-2 text-left text-xs"
    >
      <p className="break-words font-medium">{worker.name}</p>
      <p ref={ref} className="mt-1 break-words text-muted-foreground">
        {worker.machine} · {worker.status}
      </p>
      <p className="mt-1">{worker.controls}</p>
    </section>
  );
}
