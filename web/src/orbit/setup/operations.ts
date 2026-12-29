import { useSyncExternalStore } from "react";

export type Operation = {
  id: string;
  owner: "Setup" | "Memory" | "Voice" | "Decisions" | "Skills";
  title: string;
  state: "Running" | "Completed" | "Failed" | "Cancelled" | "Interrupted" | "Stopping";
  boundary: string;
  detail: string;
  updated: number;
  stop?: (() => string | Promise<string>) | undefined;
};
let operations: readonly Operation[] = [];
const listeners = new Set<() => void>();
export const operationSnapshot = () => operations;
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export const useOperations = () =>
  useSyncExternalStore(subscribe, operationSnapshot, operationSnapshot);
export function updateOperation(entry: Operation) {
  let past = 0;
  let voice = 0;
  operations = [entry, ...operations.filter((r) => r.id !== entry.id)].filter(
    (r) => r.stop || r.state === "Running" || r.state === "Stopping" || (r.owner === "Voice" ? ++voice <= 12 : ++past <= 30),
  );
  listeners.forEach((fn) => fn());
}
export function stopOperation(id: string) {
  const job = operations.find((o) => o.id === id);
  return job?.stop?.() ?? "This operation is no longer cancellable.";
}
let serial = 0;
let generation = 0;
export function beginOperation(
  owner: Operation["owner"],
  title: string,
  boundary: string,
  controller?: AbortController,
) {
  const id = "window-" + ++serial;
  const row = { owner, title, boundary, id };
  const session = generation;
  let done = false;
  const finish = (state: Operation["state"], detail: string) => {
    if (done || generation !== session) return false;
    done = true;
    updateOperation({ ...row, state, detail, updated: Date.now() });
    return true;
  };
  const stop = () => {
    if (done || generation !== session || !controller) return "No active operation.";
    controller.abort();
    finish("Cancelled", "Local request stopped. Remote completion is unknown.");
    return "Stopped waiting for " + title + ".";
  };
  updateOperation({
    ...row,
    state: "Running",
    detail: "In progress",
    updated: Date.now(),
    stop: controller ? stop : undefined,
  });
  return finish;
}
const imports = new Set<string>();
const refreshAfterImport = new Set<() => void>();

export function watchImports(refresh: () => void) {
  refreshAfterImport.add(refresh);
  return () => { refreshAfterImport.delete(refresh); };
}

export const importingNotes = () => imports.size > 0;

export function clearOperations() {
  generation++;
  imports.clear();
  operations = [];
  listeners.forEach((fn) => fn());
}

// Imports are cooperative. Never report an in-flight save as cancelled.
export function trackImport(title:string, total:number, boundary:string) {
  const id = "window-" + ++serial;
  imports.add(id);
  const session = generation;
  const row = {id,title,owner:"Memory" as const,boundary};
  let stopped = false;
  let done = false;
  function stop() {
    if (stopped || done || session!==generation) return "No active import.";
    stopped=true;
    const detail="Stopping after the current step. Saved notes will be kept.";
    updateOperation({...row,state:"Stopping",detail,updated:Date.now()});
    return detail;
  }
  let last = -Infinity;
  function progress(index:number) {
    if (stopped || done || session !== generation) return false;
    const now = Date.now();
    if (total > 20 && index !== total && now - last < 150) return false;
    last = now;
    updateOperation({...row,state:"Running",detail:"File "+index+" of "+total,updated:now,stop});
    return true;
  }
  progress(1);
  return {
    stop, progress,
    get stopping() {return stopped || session!==generation;},
    finish(saved:number,issues:number,skipped=0) {
      const detail=(stopped?"Stopped. ":"")+saved+(saved===1?" note saved. ":" notes saved. ")+(skipped?skipped+" skipped. ":"")+(issues?issues+" failed or incomplete.":"");
      if (!done && session===generation) {
        done=true;
        imports.delete(id);
        updateOperation({...row,state:stopped?"Cancelled":issues?"Interrupted":"Completed",detail,updated:Date.now()});
        if (!imports.size) refreshAfterImport.forEach(refresh => refresh());
      }
      return detail.trim();
    }
  };
}
