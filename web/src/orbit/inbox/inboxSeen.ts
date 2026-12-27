import { useSyncExternalStore } from "react";

// ADR-079. When the owner last looked at the Inbox. One ISO time in local storage. A scheduled task that finished
// after this time counts as new. The window keeps every reader in step with an event.

const KEY = "orbit.inbox.seen";
const EVENT = "orbit-inbox-seen";

export function readInboxSeen(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function markInboxSeen(now: Date = new Date()): void {
  try {
    window.localStorage.setItem(KEY, now.toISOString());
  } catch {
    // Blocked storage: the count stays until the window closes.
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function useInboxSeen(): string | null {
  return useSyncExternalStore(subscribe, readInboxSeen, () => null);
}
