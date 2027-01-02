// The sync of the window's preferences with `~/.orbit/preferences.json`. Pure logic: storage, the API, the timers and the
// notice are given in, so a test runs it with fakes. The file wins: a value in the file replaces the local one.
// `known` is what the file holds, as far as this window knows. A local write that equals `known` is an echo and sends nothing.
import { fromFileKey, isSyncableValue, isSyncedKey, toFileKey } from "./prefsKeys";

export interface PrefsApi {
  get(): Promise<{ readonly values: Readonly<Record<string, string>>; readonly revision: number }>;
  put(values: Readonly<Record<string, string | null>>): Promise<{ readonly revision: number }>;
}

export interface PrefsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  keys(): ReadonlyArray<string>;
}

export interface PrefsSyncDeps {
  readonly api: PrefsApi;
  readonly storage: PrefsStorage;
  /** Tells the in-page hooks that a key changed without a reload. Not called for a write of this window. */
  readonly notify: (key: string, value: string | null) => void;
  /** Runs once, after the first good read of the file. A write from here goes to the file. */
  readonly onFirstRead?: () => void;
  readonly debounceMs?: number;
  /** Waits before each retry of a failed PUT. After the last, the sync waits for the next change. */
  readonly retryDelaysMs?: ReadonlyArray<number>;
  /** Wait before a background retry of a failed first GET. */
  readonly hydrateRetryMs?: number;
}

export const HYDRATE_TIMEOUT_MS = 1_500;
const DEBOUNCE_MS = 600;
const RETRY_DELAYS_MS = [1_000, 3_000, 9_000] as const;
const HYDRATE_RETRY_MS = 5_000;
const HYDRATE_RETRIES = 3;

export interface PrefsSync {
  /** Reads the file once, at boot. Resolves within `timeoutMs`, never rejects. A slow or failing server leaves the local values and retries in the background. */
  hydrate(timeoutMs?: number): Promise<void>;
  /** Call after any write or removal of a local key. Keys that do not sync are ignored. */
  onLocalWrite(key: string): void;
  /** Reads the file again. Skipped when the revision is the one this window saw. Never rejects. */
  refresh(): Promise<void>;
  dispose(): void;
}

export function createPrefsSync(deps: PrefsSyncDeps): PrefsSync {
  const { api, storage, notify } = deps;
  const debounceMs = deps.debounceMs ?? DEBOUNCE_MS;
  const retryDelays = deps.retryDelaysMs ?? RETRY_DELAYS_MS;
  const hydrateRetryMs = deps.hydrateRetryMs ?? HYDRATE_RETRY_MS;

  const known = new Map<string, string>();
  const pending = new Set<string>();
  let revision = -1;
  let ready = false; // the first GET has answered: until then a local write must not reach the file
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let hydrateTimer: ReturnType<typeof setTimeout> | null = null;
  let flushing = false;
  let disposed = false;

  const syncable = (key: string, value: string | null) => isSyncedKey(key) && (value === null || isSyncableValue(value));

  function schedule(delay: number) {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => void flush(), delay);
  }

  function onLocalWrite(key: string) {
    if (disposed || !isSyncedKey(key)) return;
    const value = storage.getItem(key);
    if (!syncable(key, value) || value === (known.get(key) ?? null)) {
      pending.delete(key);
      return;
    }
    pending.add(key);
    attempts = 0;
    if (ready) schedule(debounceMs);
  }

  async function flush(): Promise<void> {
    timer = null;
    if (disposed || !ready || flushing || pending.size === 0) return;
    const sent = new Map<string, string | null>();
    for (const key of pending) sent.set(key, storage.getItem(key));
    pending.clear();
    const body: Record<string, string | null> = {};
    for (const [key, value] of sent) body[toFileKey(key)] = value;
    flushing = true;
    try {
      const result = await api.put(body);
      for (const [key, value] of sent) {
        if (value === null) known.delete(key);
        else known.set(key, value);
      }
      attempts = 0;
      // Our put is revision + 1. Any other jump means another writer: read again.
      if (result.revision === revision + 1) revision = result.revision;
      else void refresh();
    } catch {
      for (const key of sent.keys()) pending.add(key);
      const delay = retryDelays[attempts];
      attempts += 1;
      if (delay !== undefined) schedule(delay);
    } finally {
      flushing = false;
    }
    if (pending.size > 0 && timer === null && attempts === 0) schedule(debounceMs);
  }

  /** The file value goes to storage. A local change that waits to be sent wins once the first GET is done. */
  function apply(values: Readonly<Record<string, string>>) {
    const fileValues = new Map<string, string>();
    for (const [fileKey, value] of Object.entries(values)) {
      const key = fromFileKey(fileKey);
      if (isSyncedKey(key) && typeof value === "string" && isSyncableValue(value)) fileValues.set(key, value);
    }
    const first = !ready;
    for (const [key, value] of fileValues) {
      known.set(key, value);
      if (!first && pending.has(key)) continue;
      pending.delete(key);
      if (storage.getItem(key) !== value) {
        storage.setItem(key, value);
        notify(key, value);
      }
    }
    // A key that this window knew and the file lost: files win, so remove it here.
    for (const key of [...known.keys()]) {
      if (fileValues.has(key)) continue;
      known.delete(key);
      if (!pending.has(key) && storage.getItem(key) !== null) {
        storage.removeItem(key);
        notify(key, null);
      }
    }
    // A local value that the file lacks goes up: the first run seeds the whole file in one PUT.
    for (const key of storage.keys()) {
      if (isSyncedKey(key) && !fileValues.has(key)) onLocalWrite(key);
    }
  }

  async function read(force: boolean): Promise<void> {
    const file = await api.get();
    if (disposed || (!force && ready && file.revision === revision)) return;
    apply(file.values);
    const first = !ready;
    revision = file.revision;
    ready = true;
    if (first) deps.onFirstRead?.();
    if (pending.size > 0) schedule(0);
  }

  function refresh(): Promise<void> {
    return read(false).catch(() => undefined);
  }

  function hydrate(timeoutMs = HYDRATE_TIMEOUT_MS): Promise<void> {
    let retries = 0;
    const attempt = (): Promise<void> =>
      read(true).catch(() => {
        if (disposed || retries >= HYDRATE_RETRIES) return;
        retries += 1;
        hydrateTimer = setTimeout(() => void attempt(), hydrateRetryMs);
      });
    const first = attempt();
    return new Promise<void>((resolve) => {
      const limit = setTimeout(resolve, timeoutMs);
      void first.then(() => {
        clearTimeout(limit);
        resolve();
      });
    });
  }

  return {
    hydrate,
    onLocalWrite,
    refresh,
    dispose() {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      if (hydrateTimer !== null) clearTimeout(hydrateTimer);
    },
  };
}
