import { useSyncExternalStore } from "react";

// Store timing and routing only. No audio, transcripts, filenames or model output.
export type Route = "Screen" | "Context" | "Local" | "Planner" | "Unmatched" | "Replay" | "Clarify";
type Trace = {
  id: number;
  at: number;
  source: "Voice" | "Keyboard";
  route: Route;
  transcription?: number;
  dispatch: number;
  send?: number;
  reply?: number;
  playback?: number;
  stage?: string;
  outcome: "Responded" | "Cancelled" | "Failed" | "Handed off" | "Unavailable";
};
const traceIds = new WeakMap<AbortSignal, number>();
type Stage = "send" | "reply" | "playback";
const labels = { send: "Chat send", reply: "Reply wait", playback: "Speech output" };
export function startStage(signal: AbortSignal, stage: Stage) {
  const id = traceIds.get(signal);
  if (id === undefined) return () => {};
  const start = performance.now();
  let done = false;
  function patch(values: Partial<Trace>) {
    if (rows.some((row) => row.id === id))
      publish(rows.map((row) => (row.id === id ? { ...row, ...values } : row)));
  }
  const cancel = () => finish("Interrupted");
  function finish(status: string) {
    if (done) return;
    done = true;
    signal.removeEventListener("abort", cancel);
    patch({
      [stage]: Math.round(performance.now() - start),
      stage: labels[stage] + " · " + status,
    });
  }
  patch({ stage: labels[stage] + " · In progress" });
  if (signal.aborted) cancel();
  else signal.addEventListener("abort", cancel, { once: true });
  return finish;
}
export function timingParts(row: Trace) {
  return [
    ["Transcription", row.transcription],
    ["Dispatch", row.dispatch],
    [labels.send, row.send],
    [labels.reply, row.reply],
    [labels.playback, row.playback],
  ].flatMap(([label, value]) =>
    typeof value === "number" ? [{ label: String(label), value }] : [],
  );
}
let rows: readonly Trace[] = [];
let generation = 0;
let sequence = 0;
const listeners = new Set<() => void>();
function publish(next: readonly Trace[]) {
  rows = next;
  for (const notify of listeners) notify();
}
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}
const read = () => rows;
export const useActionTrace = () => useSyncExternalStore(subscribe, read, read);
export function clearTrace() {
  generation++;
  publish([]);
  return "Action timings cleared.";
}
export function exportTrace() {
  if (!rows.length) return "No action timings to export.";
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(rows, null, 2)], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "orbit-command-timings.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return "Requested a local export of timings and routes. No transcripts included.";
}
export function describeTrace() {
  const row = rows[0];
  if (!row) return "No recent command timings on this device.";
  const parts = timingParts(row);
  const longest = parts.reduce((a, b) => (a.value >= b.value ? a : b));
  return [
    row.source,
    row.route,
    row.outcome,
    row.stage,
    ...parts.map(({ label, value }) => label + " " + value + " milliseconds"),
    parts.length > 1 ? "Longest stage was " + longest.label : "",
    row.send !== undefined && row.reply === undefined ? "Check the chat before sending again." : "",
  ]
    .filter(Boolean)
    .join(". ");
}
export async function traceCommand(
  run: (mark: (route: Route) => void) => Promise<string | null>,
  signal: AbortSignal,
  source: "Voice" | "Keyboard",
  allowChat: boolean,
  transcription?: number,
) {
  const start = performance.now();
  const epoch = generation;
  let route: Route = "Local";
  let outcome: Trace["outcome"] = "Failed";
  try {
    const result = await run((next) => {
      route = next;
    });
    if (result === null) {
      route = allowChat ? "Planner" : "Unmatched";
      outcome = allowChat ? "Handed off" : "Unavailable";
    } else outcome = "Responded";
    return result;
  } finally {
    if (epoch === generation && !document.hidden) {
      traceIds.set(signal, ++sequence);
      publish([
        {
          id: sequence,
          at: Date.now(),
          source,
          route,
          ...(transcription === undefined ? {} : { transcription }),
          dispatch: Math.round(performance.now() - start),
          outcome: signal.aborted ? "Cancelled" : outcome,
        },
        ...rows.slice(0, 19),
      ]);
    }
  }
}
