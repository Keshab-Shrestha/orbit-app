import type { OrbitApi } from "./orbitApi";
import { deferOrbitApi, liveOrbitApi } from "./composeApi";
import { createLiveSlice, type LiveSlice } from "./liveApi";
import { ORBIT_API_VERSION, type LiveOptions } from "./liveHttp";
import { createMockOrbitApi } from "./mockApi";

/**
 * `mock`: fixtures in memory. `live`: every area from the Orbit data service, nothing from the mock.
 * `auto` (default): live inside Orbit.app, mock in a plain browser tab. The page asks `/orbit/api/health`.
 */
export type OrbitApiMode = "mock" | "live" | "auto";

const PROBE_TIMEOUT_MS = 2_000;

/** Reads the ORBIT_API switch. Unknown values are an error, not a silent fallback. */
export function parseOrbitApiMode(value: string | undefined): OrbitApiMode {
  const mode = (value ?? "").trim().toLowerCase();
  if (mode === "" || mode === "auto") return "auto";
  if (mode === "mock" || mode === "live") return mode;
  throw new Error(`ORBIT_API must be "mock", "live" or "auto", got "${value}".`);
}

/**
 * The live slice when this page is served by Orbit.app, else `null`. Never rejects.
 * A plain dev server has no `/orbit/api/health`, so it answers 404 or an HTML page: that is "not live".
 * A service that answers but has no store still counts as live: the pages then show the error.
 */
export async function probeLive(options: LiveOptions = {}): Promise<LiveSlice | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    const response = await doFetch(`${options.baseUrl ?? ""}/orbit/api/health`, { signal: controller.signal });
    const body = (await response.json()) as { api?: unknown };
    if (!response.ok || body.api !== ORBIT_API_VERSION) return null;
    return createLiveSlice(options);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function createOrbitApi(mode: OrbitApiMode): OrbitApi {
  if (mode === "live") return liveOrbitApi(createLiveSlice());
  if (mode === "mock") return createMockOrbitApi();
  // Auto mode can be a plain browser or a failed app health probe. Do not show
  // demo memory records as if they belonged to the owner in either case.
  const fallback = createMockOrbitApi({ seedMemoryFixtures: false });
  // Without a window (tests, node) there is no Orbit.app to find.
  if (typeof window === "undefined") return fallback;
  return deferOrbitApi(fallback, probeLive());
}

let shared: OrbitApi | null = null;

/** The process-wide client. Built on first use from ORBIT_API (default "auto"). */
export function getOrbitApi(): OrbitApi {
  shared ??= createOrbitApi(parseOrbitApiMode(import.meta.env.ORBIT_API));
  return shared;
}
