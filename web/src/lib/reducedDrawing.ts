import { useSyncExternalStore } from "react";
const listeners = new Set<() => void>();
let reduced = false;
export function reduceDrawing(next: boolean) {
  if (next === reduced) return;
  reduced = next;
  for (const onChange of listeners) onChange();
}
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
export const useReducedDrawing = () =>
  useSyncExternalStore(
    subscribe,
    () => reduced,
    () => false,
  );
