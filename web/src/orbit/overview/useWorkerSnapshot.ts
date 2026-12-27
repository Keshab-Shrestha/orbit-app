import {
  AuthDiagnosticsReadScope,
  type EnvironmentId,
  type InternalWorker,
} from "@orbit/contracts";
import { use, useEffect, useRef, useState } from "react";
import { BackgroundThreadContext } from "../../components/chat/backgroundThread";
import { useStableCallback } from "../../hooks/useStableCallback";
import { serverEnvironment } from "../../state/server";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { cancelPendingConfirmation } from "../voice/confirmation";
import { environmentSession, readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

export function useWorkerSnapshot(target: EnvironmentId | null) {
  const allowed = useEnvironmentScope(target, AuthDiagnosticsReadScope);
  const background = use(BackgroundThreadContext);
  const environmentId = allowed && !background ? target : null;
  const list = useAtomCommand(serverEnvironment.listWorkers, { reportFailure: false });
  const [snapshot, setSnapshot] = useState<{
    environmentId: EnvironmentId;
    received?: number | undefined;
    stale?: boolean;
    rows: readonly InternalWorker[] | null;
  } | null>(null);
  const version = useRef(0);
  const epoch = useRef(0);
  const observedEpoch = epoch.current;
  // Revalidate grants even when a socket stays open after an access change.
  useEffect(() => {
    if (!target || background) return;
    const check = () => {
      appAtomRegistry.refresh(environmentSession.sessionStateAtom(target));
    };
    const timer = setInterval(check, 15000);
    window.addEventListener("online", check);
    window.addEventListener("pageshow", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", check);
      window.removeEventListener("pageshow", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [target, background]);
  const refresh = useStableCallback(async () => {
    if (!environmentId) return;
    const seq = ++version.current;
    // Mark a stalled snapshot unavailable before the next ten-second poll.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), 8000);
    });
    const result = await Promise.race([
      list({ environmentId, input: {} }).catch(() => null),
      timeout,
    ]);
    clearTimeout(timer);
    if (seq !== version.current || !readEnvironmentScope(environmentId, AuthDiagnosticsReadScope))
      return;
    if (!result || result._tag === "Failure") {
      epoch.current++;
      appAtomRegistry.refresh(environmentSession.sessionStateAtom(environmentId));
    }
    setSnapshot((previous) =>
      !result || result._tag === "Failure"
        ? previous?.environmentId === environmentId
          ? { environmentId, rows: null, received: previous.received, stale: true }
          : { environmentId, rows: null }
        : { environmentId, rows: result.value, received: Date.now() },
    );
  });
  useEffect(() => {
    if (!environmentId) {
      setSnapshot(null);
      return;
    }
    const poll = () => {
      void refresh();
    };
    const reconnect = () => {
      version.current++;
      epoch.current++;
      cancelPendingConfirmation();
      setSnapshot((previous) =>
        previous?.environmentId === environmentId
          ? { environmentId, rows: null, received: previous.received, stale: true }
          : previous,
      );
      poll();
    };
    poll();
    const timer = setInterval(poll, 10000);
    window.addEventListener("online", reconnect);
    window.addEventListener("offline", reconnect);
    window.addEventListener("pageshow", reconnect);
    document.addEventListener("visibilitychange", reconnect);
    return () => {
      version.current++;
      epoch.current++;
      clearInterval(timer);
      window.removeEventListener("online", reconnect);
      window.removeEventListener("offline", reconnect);
      window.removeEventListener("pageshow", reconnect);
      document.removeEventListener("visibilitychange", reconnect);
    };
  }, [refresh, environmentId]);

  const current = snapshot?.environmentId === environmentId ? snapshot : null;
  const waiting = current?.rows?.some(
    (row) =>
      row.mode === "process" &&
      (row.transition === "pausing" ||
        row.transition === "resuming" ||
        row.events[0]?.kind === "stopping"),
  );
  useEffect(() => {
    if (!waiting || current?.stale) return;
    const timer = setTimeout(() => void refresh(), 750);
    return () => clearTimeout(timer);
  }, [waiting, current, refresh]);
  return {
    rows: current?.rows ?? null,
    failed: current?.rows === null || !!current?.stale,
    lastContact: current?.received,
    refresh,
    update(id: string, worker: InternalWorker | null | undefined) {
      if (
        !environmentId ||
        epoch.current !== observedEpoch ||
        !readEnvironmentScope(environmentId, AuthDiagnosticsReadScope)
      )
        return;
      // An older poll must never overwrite a control receipt.
      version.current++;
      setSnapshot((previous) => {
        if (worker === undefined) return { environmentId, rows: null };
        if (!previous?.rows || previous.environmentId !== environmentId) return previous;
        return {
          ...previous,
          rows: previous.rows.flatMap((row) => (row.id !== id ? [row] : worker ? [worker] : [])),
        };
      });
    },
  };
}

export function workerAlerts(rows: readonly InternalWorker[] | null) {
  return (rows ?? []).flatMap((worker) => {
    const state =
      worker.transition === "unverified"
        ? "signal unverified"
        : worker.paused
          ? worker.mode === "process"
            ? "process paused"
            : worker.mode === "request"
              ? "new requests paused"
              : "scheduled checks paused"
          : worker.running
            ? null
            : worker.mode === "process"
              ? worker.events[0]?.kind === "disconnected"
                ? "connection lost"
                : worker.outcome === "failed"
                  ? "process failed"
                  : null
              : worker.outcome === "failed"
                ? worker.mode === "request"
                  ? "last request failed"
                  : "last check failed"
                : worker.mode === "listener" && worker.lastFinish !== null
                  ? "service stopped"
                  : null;
    return state ? [worker.name + " · " + state] : [];
  });
}
