// The chat composer registers itself here, so the voice loop uses the composer's own send path
// (the same function the Send button calls) instead of touching the DOM.
import { useEffect, useRef } from "react";

export interface ComposerSink {
  /** Adds the text to the draft and sends it as a user message through the real send path. */
  sendText(text: string): Promise<void>;
  /** Types the text at the cursor of the draft. */
  insertText(text: string): boolean;
  /** False while the composer cannot take input (approval pending, no project, offline). */
  isUsable(): boolean;
}

const sinks: ComposerSink[] = [];
const waiters = new Set<() => void>();

export function registerComposerSink(sink: ComposerSink): () => void {
  sinks.push(sink);
  for (const wake of [...waiters]) wake();
  return () => {
    const index = sinks.indexOf(sink);
    if (index >= 0) sinks.splice(index, 1);
  };
}

/** The newest usable composer: the one that mounted last is the one on screen. */
export function activeComposerSink(): ComposerSink | null {
  for (let i = sinks.length - 1; i >= 0; i--) if (sinks[i]!.isUsable()) return sinks[i]!;
  return null;
}

/** Waits for a composer to mount, for example after a new draft thread opens. */
export function waitForComposerSink(timeoutMs: number): Promise<ComposerSink | null> {
  const now = activeComposerSink();
  if (now) return Promise.resolve(now);
  return new Promise((resolve) => {
    const finish = (value: ComposerSink | null) => {
      clearTimeout(timer);
      waiters.delete(check);
      resolve(value);
    };
    const check = () => {
      const found = activeComposerSink();
      if (found) finish(found);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    waiters.add(check);
  });
}

type SinkHandlers = {
  readonly usable: boolean;
  readonly appendAndSend: (text: string) => Promise<void>;
  readonly insertAtCursor: (text: string) => boolean;
};

/** Mount in the composer. The handlers may change on every render. */
export function useComposerVoiceSink(handlers: SinkHandlers): void {
  const latest = useRef(handlers);
  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- publishes the committed handlers to the voice loop registry
  useEffect(() => {
    latest.current = handlers;
  });
  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- registers this composer with the voice loop while it is mounted
  useEffect(
    () =>
      registerComposerSink({
        sendText: (text) => latest.current.appendAndSend(text),
        insertText: (text) => latest.current.insertAtCursor(text),
        isUsable: () => latest.current.usable,
      }),
    [],
  );
}

/**
 * Types into the focused Orbit text field when no composer takes it (settings search, dialogs).
 * Returns false when the focus is not a plain text field.
 */
export function insertIntoFocusedField(doc: Document, text: string): boolean {
  const el = doc.activeElement;
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false;
  if (el.disabled || el.readOnly || el.type === "password") return false;
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  el.setRangeText(text, start, end, "end");
  el.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}
