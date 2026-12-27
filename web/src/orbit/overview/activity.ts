import { useSyncExternalStore } from "react";
import { cancelPendingConfirmation } from "../voice/confirmation";
type Selection = { machine: string | null; section: string };
let current: Selection | null = null;
const listeners = new Set<() => void>();
function publish(value: Selection | null) {
  cancelPendingConfirmation();
  current = value;
  for (const listener of listeners) listener();
}
let navigate: ((target: Selection) => void) | undefined;
export function bindActivityNavigation(handler: NonNullable<typeof navigate>) {
  navigate = handler;
  return () => {if(navigate===handler) navigate=undefined;};
}
export function syncActivity(value: Selection | null) {
  if (current?.machine !== value?.machine || current?.section !== value?.section) publish(value);
}
export function openActivity(section = "", machine: string | null = current?.machine ?? null) {
  publish({ section, machine });
  navigate?.({section,machine});
}
export function closeActivity() {
  if (current) publish(null);
}
export const activityState = () => current;
export function useActivity() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    activityState,
    () => null,
  );
}
