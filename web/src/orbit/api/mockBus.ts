import type { OrbitArea, OrbitChange, OrbitUnsubscribe } from "./orbitApi";

/** In-memory change bus of the mock. Listeners that throw do not stop the others. */
export interface MockBus {
  subscribe(area: OrbitArea, listener: (change: OrbitChange) => void): OrbitUnsubscribe;
  emit(change: OrbitChange): void;
}

export function createMockBus(): MockBus {
  const listeners = new Map<OrbitArea, Set<(change: OrbitChange) => void>>();
  return {
    subscribe(area, listener) {
      const set = listeners.get(area) ?? new Set();
      set.add(listener);
      listeners.set(area, set);
      return () => {
        set.delete(listener);
      };
    },
    emit(change) {
      for (const listener of [...(listeners.get(change.area) ?? [])]) {
        try {
          listener(change);
        } catch (cause) {
          // A broken listener must not hide the change from the rest. Report it on the next tick.
          queueMicrotask(() => {
            throw cause;
          });
        }
      }
    },
  };
}
