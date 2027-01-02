import { useSyncExternalStore } from "react";

// The project whose team window is open. Any view can open it, and one host shows it.
let shown: string | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function openTeam(project: string | null): void {
  shown = project;
  for (const listener of listeners) listener();
}
export const useOpenTeam = (): string | null => useSyncExternalStore(subscribe, () => shown);
