import { usePrimaryEnvironmentId } from "../../state/environments";
import { environmentSession } from "../../state/session";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import * as Schema from "effect/Schema";
import { useEffect } from "react";
import { fetchSessionState, PrimaryEnvironmentRequestError } from "./auth";
import { cancelPendingConfirmation } from "../../orbit/voice/confirmation";

// Transport loss is recoverable. Only a fresh response from the owner can end
// the current session. A full navigation drops all in-memory RPC and view caches.
export function useSessionContinuity(enabled: boolean) {
  const primary = usePrimaryEnvironmentId();
  useEffect(() => {
    let last: string | undefined;
    if (!enabled) return;
    let generation = 0;
    let pending = false;
    let ended = false;
    async function check() {
      if (pending || ended) return;
      generation += 1;
      const current = generation;
      pending = true;
      try {
        const session = await fetchSessionState();
        if (generation === current) pending = false;
        if (generation !== current) return;
        if (session.authenticated) {
          const next = JSON.stringify(session.permissions ?? session.scopes);
          if (last !== next) {
            if (last !== undefined) cancelPendingConfirmation();
            if (primary) appAtomRegistry.refresh(environmentSession.sessionStateAtom(primary));
            last = next;
          }
          return;
        }
      } catch (error) {
        if (generation === current) pending = false;
        if (!(Schema.is(PrimaryEnvironmentRequestError)(error) && error.status === 401)) return;
      
      }
      if (generation !== current) return;
      ended = true;
      cancelPendingConfirmation();
      window.location.replace("/pair");
    }
    function changed() {
      generation += 1;
      pending = false;
      cancelPendingConfirmation();
      void check();
    }
    void check();
    const timer = setInterval(check, 7500);
    window.addEventListener("focus", check);
    const events = ["online", "offline", "pagehide", "pageshow"];
    for (const event of events) window.addEventListener(event, changed);
    document.addEventListener("visibilitychange", changed);
    return () => {
      generation += 1;
      clearInterval(timer);
      window.removeEventListener("focus", check);
      for (const event of events) window.removeEventListener(event, changed);
      document.removeEventListener("visibilitychange", changed);
    };
  }, [enabled, primary]);
}
