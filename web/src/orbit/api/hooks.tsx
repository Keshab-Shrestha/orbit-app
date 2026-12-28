import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import {macDesktop} from "../../lib/macDefaults";
import { importingNotes, watchImports } from "../setup/operations";
import type { OrbitApi, OrbitArea } from "./orbitApi";
import { createTicketCounter, stateFor, type Stored } from "./querySequence";
import { getOrbitApi } from "./resolveOrbitApi";

const OrbitApiContext = createContext<OrbitApi | null>(null);

/** Optional. Tests and stories use it to give a page its own client. Pages work without it. */
export function OrbitApiProvider({
  api,
  children,
}: {
  readonly api: OrbitApi;
  readonly children: ReactNode;
}) {
  return <OrbitApiContext.Provider value={api}>{children}</OrbitApiContext.Provider>;
}

/** The client for the Orbit pages: the provider's, or the shared one chosen by ORBIT_API. */
export function useOrbitApi(): OrbitApi {
  return useContext(OrbitApiContext) ?? getOrbitApi();
}

export type OrbitQuery<T> = (
  | { readonly status: "loading"; readonly data: null; readonly error: null }
  | { readonly status: "ready"; readonly data: T; readonly error: null }
  | { readonly status: "error"; readonly data: null; readonly error: Error }
) & {
  /** Loads again from the start: the query goes back to "loading". Use it for a "Try again" button. */
  readonly reload: () => void;
};

type QueryState<T> = Omit<OrbitQuery<T>, "reload">;

const LOADING = { status: "loading", data: null, error: null } as const;

/**
 * Loads data and loads it again after every change in `areas`.
 * `load` must be stable (wrap it in useCallback) or it runs on every render.
 * A response that arrives after a newer one is dropped. When `load` or `areas` change, the query is "loading" again at once.
 */
export function useOrbitQuery<T>(
  areas: ReadonlyArray<OrbitArea>,
  load: (api: OrbitApi) => Promise<T>,
): OrbitQuery<T> {
  const api = useOrbitApi();
  const [attempt, setAttempt] = useState(0);
  const [stored, setStored] = useState<Stored<QueryState<T>>>({ owner: null, key: "", state: LOADING });
  const areaKey = areas.join(",");
  const key = `${areaKey}#${attempt}`;
  const run = useCallback(() => load(api), [api, load]);
  const reload = useCallback(() => setAttempt((count) => count + 1), []);

  useEffect(() => {
    const tickets = createTicketCounter();
    const land = (ticket: number, state: QueryState<T>) => {
      if (tickets.isCurrent(ticket)) setStored({ owner: run, key, state });
    };
    let pending=false;
    let queued=false;
    let stopped=false;
    const watched=macDesktop&&areaKey.split(",").some(a=>["tasks","workflows","agents","routines"].includes(a));
    const brain = macDesktop && areaKey.split(",").includes("brain");
    const refresh = () => {
      if(stopped)return;
      if((watched || brain)&&pending){queued=true;return;}
      pending=true;
      const ticket = tickets.next();
      run().then(
        (data) => land(ticket, { status: "ready", data, error: null }),
        (cause: unknown) =>
          land(ticket, {
            status: "error",
            data: null,
            error: cause instanceof Error ? cause : new Error(String(cause)),
          }),
      ).finally(()=>{
        pending=false;
        if(queued&&!stopped){queued=false;refresh();}
      });
    };
    let scheduled: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      if (!macDesktop) return refresh();
      if (scheduled !== undefined) return;
      scheduled = setTimeout(() => {
        scheduled = undefined;
        refresh();
      }, 32);
    };
    refresh();
    const reconcile=()=>{if(!document.hidden&&navigator.onLine&&!pending)changed();};
    const timer=watched?window.setInterval(reconcile,60000):undefined;
    if(watched){
      window.addEventListener("online",reconcile);
      window.addEventListener("pageshow",reconcile);
      document.addEventListener("visibilitychange",reconcile);
    }
    const stops = areaKey
      .split(",")
      .filter((area): area is OrbitArea => area !== "")
      .map((area) => api.subscribe(area, change => {
        if (brain && area === "brain" && change.type === "created" && importingNotes()) return;
        changed();
      }));
    if (brain) stops.push(watchImports(changed));
    return () => {
      stopped=true;
      window.clearInterval(timer);
      window.removeEventListener("online",reconcile);
      window.removeEventListener("pageshow",reconcile);
      document.removeEventListener("visibilitychange",reconcile);
      clearTimeout(scheduled);
      tickets.invalidate();
      for (const stop of stops) stop();
    };
  }, [api, areaKey, key, run]);

  return { ...stateFor<QueryState<T>, QueryState<T>>(stored, run, key, LOADING), reload } as OrbitQuery<T>;
}
