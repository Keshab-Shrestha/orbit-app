// Test helpers for the live client: an EventSource built on fetch (Node has none), and a fetch that
// adds the headers a signed-in browser page adds. Used by tests only.

import type { EventSourceFactory, EventSourceLike } from "./liveHttp";

/** The fake sidecar of the test server accepts exactly this cookie. */
export const TEST_COOKIE = "orbit_session=good";

/** A fetch that sends the session cookie and the page origin, as the Orbit window does. */
export function pageFetch(base: string, cookie: string | null = TEST_COOKIE): typeof fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    if (cookie !== null) headers.set("cookie", cookie);
    headers.set("origin", base);
    return fetch(input, { ...init, headers });
  };
}

/** Enough of EventSource for the live client: named events, `onerror`, `close`, `readyState`. */
export function fetchEventSource(base: string, cookie: string | null = TEST_COOKIE): EventSourceFactory {
  return (url) => {
    const handlers = new Map<string, Array<(event: { data?: string }) => void>>();
    const controller = new AbortController();
    const source: EventSourceLike = {
      readyState: 0,
      onerror: null,
      addEventListener: (type, listener) => handlers.set(type, [...(handlers.get(type) ?? []), listener]),
      close: () => {
        (source as { readyState: number }).readyState = 2;
        controller.abort();
      },
    };
    const fail = () => {
      (source as { readyState: number }).readyState = 2;
      source.onerror?.({});
    };
    void (async () => {
      try {
        const response = await pageFetch(base, cookie)(url, { signal: controller.signal });
        if (!response.ok || response.body === null) return fail();
        (source as { readyState: number }).readyState = 1;
        const decoder = new TextDecoder();
        let buffer = "";
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          buffer += decoder.decode(chunk, { stream: true });
          let end = buffer.indexOf("\n\n");
          while (end >= 0) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const event = block.split("\n").find((line) => line.startsWith("event: "))?.slice(7);
            const data = block.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
            for (const listener of handlers.get(event ?? "message") ?? []) listener({ data: data ?? "" });
            end = buffer.indexOf("\n\n");
          }
        }
        if (!controller.signal.aborted) fail();
      } catch {
        if (!controller.signal.aborted) fail();
      }
    })();
    return source;
  };
}
