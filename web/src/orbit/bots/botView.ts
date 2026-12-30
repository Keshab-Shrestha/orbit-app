import { useSyncExternalStore } from "react";

/** The parts of the window of a bot. */
export const BOT_VIEWS = { talk: "Talk", jobs: "Jobs", notes: "Notes", setup: "Setup" } as const;
export type BotView = keyof typeof BOT_VIEWS;
interface Shown {
  readonly thread: string | null;
  readonly view: BotView;
  /** The job that the owner picked, or null for the newest one. */
  readonly job: string | null;
}

const TALK: Shown = { thread: null, view: "talk", job: null };
let shown = TALK;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Another chat always starts with Talk. */
export function showBotView(thread: string, view: BotView, job: string | null = null): void {
  shown = { thread, view, job };
  for (const listener of listeners) listener();
}
export const useBotView = (thread: string): Shown => useSyncExternalStore(subscribe, () => (shown.thread === thread ? shown : TALK));
