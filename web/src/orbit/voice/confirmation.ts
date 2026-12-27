import { useSyncExternalStore } from "react";
// The most recent preview supersedes every other pending action in this window.
// Keep only an opaque ID globally. The revision belongs to its mounted control.
let latest: symbol | null = null;
const subscribers = new Set<()=>void>();
function publish(id:symbol|null) {
  latest = id;
  for (const change of subscribers) change();
}
function subscribe(change:()=>void) {
  subscribers.add(change);
  return ()=>{subscribers.delete(change);};
}
export function usePendingDecision() {
  return !!useSyncExternalStore(subscribe,()=>latest,()=>null);
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", cancelPendingConfirmation);
  window.addEventListener("popstate", cancelPendingConfirmation);
  window.addEventListener("keydown", event => {
    if (event.key === "Escape") cancelPendingConfirmation();
  },true);
}

export function cancelPendingConfirmation() {
  publish(null);
}

export class VoiceConfirmation {
  private preview: { id: symbol; revision: string; until: number } | null = null;

  request(revision: string) {
    const id = Symbol();
    this.preview = { id, revision, until: Date.now() + 30_000 };
    publish(id);
    setTimeout(()=>{if (id===latest) publish(null);},30000);
    return id;
  }

  cancel() {
    if (this.preview?.id === latest) publish(null);
    this.preview = null;
  }

  pending(revision: string, token?: symbol) {
    if (token && token !== latest) return false;
    const p = this.preview;
    return p !== null && p.id === latest && p.revision === revision && p.until > Date.now();
  }

  consume(revision: string) {
    const current = this.preview;
    const valid = current !== null && current.id === latest && current.revision === revision && current.until > Date.now();
    this.cancel();
    return valid;
  }
}
