import { useSyncExternalStore } from "react";
import { macDesktop } from "./macDefaults";

/** Chats that wait for their folder, each with the chat that uses the folder now. */
export type CheckoutWaits = ReadonlyMap<string, string>;

const NONE: CheckoutWaits = new Map();
// Orbit retries a waiting chat every 1.5 seconds. A normal start is over before the first read.
const FIRST_READ_MS = 700;
const READ_MS = 1500;

const listeners = new Set<() => void>();
let waits = NONE;
let timer: number | undefined;

function publish(next: CheckoutWaits) {
  const same =
    next.size === waits.size &&
    [...next].every(([thread, blocker]) => waits.get(thread) === blocker);
  if (same) return;
  waits = next;
  for (const listener of listeners) listener();
}

async function read() {
  if (!document.hidden) {
    try {
      const response = await fetch("/api/rag/mac-resources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "waits" }),
        redirect: "error",
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Checkout waits unavailable");
      const rows: { thread: string; blocker: string }[] = await response.json();
      publish(new Map(rows.map((row) => [row.thread, row.blocker])));
    } catch {
      // The chat then shows its usual state. An old reason would be wrong.
      publish(NONE);
    }
  }
  timer = listeners.size > 0 ? window.setTimeout(read, READ_MS) : undefined;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  timer ??= window.setTimeout(read, FIRST_READ_MS);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) waits = NONE;
  };
}

const idle = () => () => {};

/** Reads while `active`, which is true only while a chat starts. All readers share one request. */
export function useCheckoutWaits(active: boolean): CheckoutWaits {
  const enabled = macDesktop && active;
  return useSyncExternalStore(enabled ? subscribe : idle, () => (enabled ? waits : NONE));
}
