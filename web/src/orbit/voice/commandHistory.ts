import { useSyncExternalStore } from "react";
import { shortcutSpeech } from "./shortcutActions";

// Session-only diagnostics. Never retain input, transcripts, target names,
// replies or audio. A handler returning does not imply backend completion.
type Entry = { id: number; at: number; action: keyof typeof shortcutSpeech; status: "Requested" | "Responded" | "Canceled" | "Failed" };
const bindings = new Map(Object.entries(shortcutSpeech).flatMap(([id, phrases]) =>
  phrases.map(phrase => [phrase, id as Entry["action"]] as const)));
let sequence = 0;
let entries: readonly Entry[] = [];
const listeners = new Set<() => void>();
function publish(next: readonly Entry[]) {
  entries = next;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const readCommandHistory = () => entries;
export const useCommandHistory = () => useSyncExternalStore(subscribe, readCommandHistory, readCommandHistory);
export function clearCommandHistory() { publish([]); }
export function describeCommandHistory() {
  return entries.slice(0, 5).map(row => shortcutSpeech[row.action][0] + ". " + row.status).join(". ") ||
    "No recent shortcut requests.";
}
export function beginShortcut(command: string) {
  const action = bindings.get(command);
  if (!action) return;
  const id = ++sequence;
  publish([{ id, action, at: Date.now(), status: "Requested" }, ...entries.slice(0, 19)]);
  return (status: Exclude<Entry["status"], "Requested">) => {
    if (entries.some(row => row.id === id && row.status === "Requested"))
      publish(entries.map(row => row.id === id ? { ...row, status } : row));
  };
}
