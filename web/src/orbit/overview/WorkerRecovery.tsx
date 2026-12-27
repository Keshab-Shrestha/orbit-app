import type { InternalWorker } from "@orbit/contracts";
import { macDesktop } from "../../lib/macDefaults";
import { useRef, useState } from "react";
import { useVoiceActions } from "../voice/voiceActions";
import { Button } from "../../components/ui/button";

function outcome(row: InternalWorker) {
  if (row.contactLost || row.transition === "unverified" || row.events[0]?.kind === "disconnected")
    return "Unverified · check the owner";
  if (row.transition || row.events[0]?.kind === "stopping") return "Awaiting owner";
  if (row.mode === "process" && !row.running)
    return row.events[0]?.kind === "stopped"
      ? "Stopped"
      : row.outcome === "completed"
        ? "Completed"
        : row.outcome === "failed"
          ? "Failed"
          : "Interrupted";
  return row.paused ? "Paused" : row.mode === "process" ? "Running" : "Enabled";
}

export function WorkerRecovery({
  rows,
  failed,
  machine,
  refresh,
  choose,
}: {
  rows: readonly InternalWorker[] | null;
  failed: boolean;
  machine: string;
  refresh: () => Promise<void>;
  choose: (row: InternalWorker) => string;
}) {
  const panel = useRef<HTMLDetailsElement>(null);
  const order = useRef<string | null>(null);
  const recent = (rows ?? [])
    .filter((w) => w.lastControl)
    .sort((a, b) => b.lastControl!.at - a.lastControl!.at);
  const attempts = (macDesktop ? rows ?? [] : recent)
    .flatMap((w) => (w.attempts ?? []).map((a) => ({ ...a, name: w.name })))
    .sort((a, b) => b.at - a.at);
  const describeAttempt = (a: (typeof attempts)[number]) =>
    [
      a.name,
      a.action,
      a.result === "dispatched" ? "sent, outcome unconfirmed" : a.result,
      new Date(a.at).toLocaleString(),
    ].join(" · ");
  const history = useRef<HTMLDetailsElement>(null);
  const [workerPage, setWorkerPage] = useState(0);
  const [attemptPage, setAttemptPage] = useState(0);
  const last = Math.max(0, Math.ceil(recent.length/5)-1);
  const lastAttempt = Math.max(0, Math.ceil(attempts.length/5)-1);
  const current = Math.min(workerPage,last);
  const currentAttempt = Math.min(attemptPage,lastAttempt);
  const signature = JSON.stringify([
    machine,
    recent.map((w) => [w.id, w.lastStart, w.lastControl?.at,w.revision,outcome(w)]),
  ]);
  const describe = (w: InternalWorker) =>
    [
      w.name,
      w.lastControl!.action + " requested",
      new Date(w.lastControl!.at).toLocaleString(),
      outcome(w),
    ].join(". ");
  const unavailable = failed
    ? "Worker status unavailable. Refresh before acting."
    : !rows
      ? "Waiting for a fresh worker snapshot."
      : "";
  const readPage = (page:number) => {
    if (unavailable) return unavailable;
    order.current = signature;
    setWorkerPage(page);
    if (macDesktop && panel.current) panel.current.open = true;
    return (
      machine +
      ". " +
      (recent.length
        ? recent
            .slice(page*5, page*5+5)
            .map((w, i) => i + 1 + ". " + describe(w))
            .join(". ")
        : "No worker controls reported by this engine.")
    );
  };
  const read = () => readPage(current);
  function readAttempts(page:number) {
    if (unavailable) return unavailable;
    setAttemptPage(page);
    if (macDesktop && history.current && panel.current) {
      panel.current.open = true;
      history.current.open = true;
    }
    return attempts.slice(page*5,page*5+5).map(describeAttempt).join(". ") || "No detailed attempts from this engine.";
  }
  useVoiceActions([
    ...(macDesktop && current<last ? [{phrases:["older worker changes"],run:()=>readPage(current+1)}] : []),
    ...(macDesktop && current>0 ? [{phrases:["newer worker changes"],run:()=>readPage(current-1)}] : []),
    ...(macDesktop && currentAttempt<lastAttempt ? [{phrases:["older control attempts"],run:()=>readAttempts(currentAttempt+1)}] : []),
    ...(macDesktop && currentAttempt>0 ? [{phrases:["newer control attempts"],run:()=>readAttempts(currentAttempt-1)}] : []),
    {
      phrases: ["show worker recovery", "show shared controls"],
      run: () => {
        if (panel.current) {
          panel.current.open = true;
          panel.current.scrollIntoView({ block: "nearest" });
        }
        return read();
      },
    },
    {
      phrases: ["read control attempts"],
      run: () => readAttempts(currentAttempt),
    },
    { phrases: ["read worker recovery", "read shared controls"], run: read },
    {
      phrases: ["read last worker change"],
      run: () =>
        unavailable ||
        (recent[0] ? machine + ". " + describe(recent[0]) : "No worker controls reported."),
    },
    {
      phrases: ["close worker recovery"],
      run: () => {
        if (panel.current) panel.current.open = false;
        return "Recovery closed.";
      },
    },
    {
      phrases: ["refresh worker recovery"],
      run: async () => {
        await refresh();
        return "Refresh requested. Say read worker recovery.";
      },
    },
    {
      phrases: ["open worker change"],
      prefix: "open worker change",
      run: (value) => {
        if (unavailable) return unavailable;
        if (order.current !== signature)
          return "Say read worker recovery before choosing a number.";
        const page = macDesktop ? recent.slice(current*5,current*5+5) : recent;
        const row = page[Number(value.match(/^(\d+)[.!?]?$/)?.[1]) - 1];
        return row ? choose(row) : "Choose a listed change.";
      },
    },
  ]);
  return (
    <details ref={panel} className="border-b pb-2 text-xs">
      <summary className="cursor-pointer py-1 font-medium">
        Worker recovery · {failed ? "Offline" : !rows ? "Connecting" : recent.length + " recent"}
      </summary>
      <p className="py-2 text-muted-foreground">
        {unavailable ||
          "Latest request per worker on this engine, across devices. The current state can change independently. Reconnecting never repeats a request."}
      </p>
      <ol className="max-h-56 divide-y overflow-auto">
        {(macDesktop ? recent.slice(current*5,current*5+5) : recent).map((w, i) => (
          <li key={w.id}>
            <button
              type="button"
              disabled={failed}
              className="flex w-full items-center gap-2 rounded-md p-2 text-left hover:bg-muted"
              onClick={() => choose(w)}
            >
              <span className="tabular-nums">{i + 1}</span>
              <span className="min-w-0 flex-1">
                <strong className="block truncate font-medium">{w.name}</strong>
                <span className="text-muted-foreground">
                  {w.lastControl!.action} requested · {new Date(w.lastControl!.at).toLocaleString()}
                </span>
              </span>
              <span>
                {failed ? "Last known · " : ""}
                {outcome(w)}
              </span>
            </button>
          </li>
        ))}
      </ol>
      {macDesktop && last>0 && <div className="flex justify-between items-center">
        <Button size="xs" variant="ghost" disabled={failed || !current} onClick={()=>readPage(current-1)}>Newer worker changes</Button>
        {current+1} / {last+1}
        <Button size="xs" variant="ghost" disabled={failed || current===last} onClick={()=>readPage(current+1)}>Older worker changes</Button>
      </div>}
      {attempts.length > 0 && (
        <details ref={history} className="py-2">
          <summary>Control attempts · {attempts.length}</summary>
          <p>Up to 12 accepted requests per worker. Sent requests may still be unconfirmed.</p>
          <ol className="max-h-48 divide-y overflow-auto">
            {(macDesktop ? attempts.slice(currentAttempt*5,currentAttempt*5+5) : attempts).map((a) => (
              <li className="py-2" key={a.id}>
                {describeAttempt(a)} · {a.id.slice(0, 8)}
              </li>
            ))}
          </ol>
          {macDesktop && lastAttempt>0 && <div className="flex justify-between items-center">
            <Button size="xs" variant="ghost" disabled={failed || !currentAttempt} onClick={()=>readAttempts(currentAttempt-1)}>Newer control attempts</Button>
            {currentAttempt+1} / {lastAttempt+1}
            <Button size="xs" variant="ghost" disabled={failed || currentAttempt===lastAttempt} onClick={()=>readAttempts(currentAttempt+1)}>Older control attempts</Button>
          </div>}
        </details>
      )}
      <Button size="xs" variant="ghost" onClick={() => void refresh()}>
        Refresh recovery
      </Button>
    </details>
  );
}
