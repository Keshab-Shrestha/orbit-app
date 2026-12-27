// The HTTP and SSE plumbing of the live client. No domain knowledge: see liveApi.ts.
// Contract: core/API.md. Same origin only: the proxy refuses a foreign Origin.

import {trackRequest} from "./requestActivity";
import type { OrbitArea, OrbitChange, OrbitUnsubscribe } from "./orbitApi";

/** The `/orbit/api` surface version this client speaks. */
export const ORBIT_API_VERSION = 1;
const PREFIX = "/orbit/api";
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

/** An answer the Orbit data service refused, or no answer at all (`code` "unreachable"). */
// @effect-diagnostics-next-line extendsNativeError:off -- a page error for React and promises, not an Effect failure
export class OrbitApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "OrbitApiError";
    this.status = status;
    this.code = code;
  }
}

/** The part of the browser EventSource this client uses. Tests pass a fake. */
export interface EventSourceLike {
  readonly readyState: number;
  addEventListener(type: string, listener: (event: { data?: string }) => void): void;
  onerror: ((event: unknown) => void) | null;
  close(): void;
}
export type EventSourceFactory = (url: string) => EventSourceLike;

export interface LiveOptions {
  /** Empty for the page origin. Tests give the test server. */
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
  readonly eventSource?: EventSourceFactory;
}

const EVENT_SOURCE_CLOSED = 2;
const COLLECTION_AREAS: ReadonlySet<string> = new Set(["agents", "tasks", "memory", "brain", "workflows", "routines", "projects", "skills", "plugins", "apps", "replies", "dashboard", "computer", "improvements", "preferences"]);

export interface LiveHttp {
  /** One JSON call. `undefined` body sends none. A 204 answers `undefined`. */
  request<T>(method: string, path: string, body?: unknown): Promise<T>;
  /** One call with a raw body (a file). Same errors as `request`. */
  send<T>(method: string, path: string, body: Blob): Promise<T>;
  /** `GET /health`. Rejects when the service is not there. */
  health(): Promise<{ readonly api: number; readonly store: "ready" | "unavailable" }>;
  /** Calls `listener` for a change in `area`. One shared stream; it closes with the last listener. */
  subscribe(area: OrbitArea, listener: (change: OrbitChange) => void): OrbitUnsubscribe;
}

function parseError(status: number, text: string): OrbitApiError {
  try {
    const body = JSON.parse(text) as { error?: { code?: unknown; message?: unknown } };
    const { code, message } = body.error ?? {};
    if (typeof code === "string" && typeof message === "string") {
      return new OrbitApiError(status, code, message);
    }
  } catch {
    // not JSON: fall through
  }
  return new OrbitApiError(status, "http_error", `The Orbit data service answered HTTP ${status}.`);
}

export function createLiveHttp(options: LiveOptions = {}): LiveHttp {
  const base = options.baseUrl ?? "";
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const makeSource: EventSourceFactory =
    options.eventSource ?? ((url) => new EventSource(url) as unknown as EventSourceLike);

  function call<T>(method:string,path:string,extra:RequestInit):Promise<T>{
    return trackRequest(method,path,()=>sendRequest<T>(method,path,extra));
  }

  async function sendRequest<T>(method: string, path: string, extra: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await doFetch(`${base}${PREFIX}${path}`, { method, credentials: "same-origin", ...extra });
    } catch (cause) {
      throw new OrbitApiError(
        0,
        "unreachable",
        `Cannot reach the Orbit data service (${cause instanceof Error ? cause.message : "network error"}). Is Orbit running?`,
      );
    }
    const text = await response.text();
    if (!response.ok) throw parseError(response.status, text);
    if (response.status === 204 || text === "") return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new OrbitApiError(response.status, "bad_response", "The Orbit data service sent text that is not JSON.");
    }
  }

  const request = <T>(method: string, path: string, body?: unknown): Promise<T> =>
    call<T>(
      method,
      path,
      body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    );
  const send = <T>(method: string, path: string, body: Blob): Promise<T> =>
    call<T>(method, path, { headers: { "content-type": body.type || "application/octet-stream" }, body });

  const listeners = new Map<OrbitArea, Set<(change: OrbitChange) => void>>();
  let source: EventSourceLike | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryMs = RECONNECT_MIN_MS;

  const total = () => [...listeners.values()].reduce((n, set) => n + set.size, 0);
  const deliver = (change: OrbitChange) => {
    for (const listener of [...(listeners.get(change.area) ?? [])]) {
      try {
        listener(change);
      } catch (cause) {
        queueMicrotask(() => {
          throw cause;
        });
      }
    }
  };
  /** After a connect or a missed change, every collection must load again. */
  const resetAll = () => {
    for (const area of COLLECTION_AREAS) deliver({ area: area as OrbitArea, type: "reset" });
  };

  function open() {
    if (source !== null || total() === 0) return;
    const next = makeSource(`${base}${PREFIX}/events`);
    source = next;
    next.addEventListener("ready", () => {
      retryMs = RECONNECT_MIN_MS;
      resetAll(); // a change may have happened before the stream opened
    });
    next.addEventListener("reset", resetAll);
    next.addEventListener("change", (event) => {
      try {
        const change = JSON.parse(event.data ?? "") as { collection: string; id?: string; kind: string };
        if (!COLLECTION_AREAS.has(change.collection)) return;
        deliver({
          area: change.collection as OrbitArea,
          type: change.kind as OrbitChange["type"],
          ...(change.id === undefined ? {} : { id: change.id }),
        });
      } catch {
        resetAll(); // a notice we cannot read: load again to be safe
      }
    });
    next.onerror = () => {
      // The browser retries by itself, unless the answer was an HTTP error: then the stream is closed.
      if (next.readyState !== EVENT_SOURCE_CLOSED || source !== next) return;
      next.close();
      source = null;
      if (retryTimer !== null || total() === 0) return;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        open();
      }, retryMs);
      retryMs = Math.min(retryMs * 2, RECONNECT_MAX_MS);
    };
  }

  function subscribe(area: OrbitArea, listener: (change: OrbitChange) => void): OrbitUnsubscribe {
    const set = listeners.get(area) ?? new Set();
    set.add(listener);
    listeners.set(area, set);
    open();
    return () => {
      set.delete(listener);
      if (total() > 0) return;
      source?.close();
      source = null;
      if (retryTimer !== null) clearTimeout(retryTimer);
      retryTimer = null;
    };
  }

  async function health() {
    const body = await request<{ api?: unknown; store?: unknown }>("GET", "/health");
    if (body?.api !== ORBIT_API_VERSION) {
      throw new OrbitApiError(0, "version_mismatch", `The Orbit data service speaks version ${String(body?.api)}, this page speaks ${ORBIT_API_VERSION}.`);
    }
    return { api: ORBIT_API_VERSION, store: body.store === "ready" ? ("ready" as const) : ("unavailable" as const) };
  }

  return { request, send, health, subscribe };
}
