// The I/O side of the preference sync: the real local storage, the Orbit API, the page events. Started once, at boot, by `main.tsx`.
// Every write to an allowlisted local-storage key goes through one hook on `Storage.prototype`, so no writer in the code needs to know about the sync.
import type { OrbitApi } from "../api/orbitApi";
import { moveToDefaultTheme } from "./defaultTheme";
import { createPrefsSync, type PrefsStorage, type PrefsSync } from "./prefsSync";

let started: PrefsSync | null = null;

/** Tells the same-window listeners (`useLocalStorage`, the theme hook) about a key that the file changed. */
function announce(key: string, value: string | null) {
  try {
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: value, storageArea: window.localStorage }));
  } catch {
    // A page that cannot make the event keeps the new value until the next read.
  }
}

function hookStorageWrites(sync: PrefsSync) {
  const proto = Storage.prototype;
  const { setItem, removeItem } = proto;
  const tell = (self: Storage, key: string) => {
    if (self !== window.localStorage) return;
    try {
      sync.onLocalWrite(key);
    } catch {
      // The sync must never break a write of the app.
    }
  };
  proto.setItem = function (this: Storage, key: string, value: string) {
    setItem.call(this, key, value);
    tell(this, key);
  };
  proto.removeItem = function (this: Storage, key: string) {
    removeItem.call(this, key);
    tell(this, key);
  };
}

/**
 * Hydrates the window from `~/.orbit/preferences.json` and keeps both in step. Waits at most 1500 ms and never rejects:
 * a slow or failing service leaves the local values and the sync retries in the background. Safe to call twice.
 */
export function startPrefsSync(api: Pick<OrbitApi, "preferences" | "subscribe">): Promise<void> {
  if (started !== null || typeof window === "undefined") return Promise.resolve();
  try {
    const storage = window.localStorage;
    const values: PrefsStorage = {
      getItem: (key) => storage.getItem(key),
      setItem: (key, value) => storage.setItem(key, value),
      removeItem: (key) => storage.removeItem(key),
      keys: () => Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? ""),
    };
    const sync = createPrefsSync({
      api: api.preferences,
      storage: values,
      notify: announce,
      onFirstRead: () => moveToDefaultTheme(values, announce),
    });
    started = sync;
    hookStorageWrites(sync);
    api.subscribe("preferences", () => void sync.refresh());
    window.addEventListener("focus", () => void sync.refresh());
    return sync.hydrate();
  } catch {
    return Promise.resolve(); // blocked storage: the app runs on defaults
  }
}
