// @effect-diagnostics globalTimers:off - a manual clock for the supervisor tests. No real wait.
import type { SupervisorTimers } from "./TelegramSupervisor.ts";

/** Timers that run only when a test moves the clock. `advance` runs each due timer in order and lets its work finish. */
export const makeFakeClock = () => {
  let time = 1_000_000;
  let next = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  const fake: SupervisorTimers = {
    set: (run, ms) => {
      const id = next++;
      timers.set(id, { at: time + ms, run });
      return id;
    },
    clear: (handle) => void timers.delete(handle as number),
  };
  const advance = async (ms: number) => {
    const end = time + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= end).toSorted((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) break;
      timers.delete(due[0]);
      time = Math.max(time, due[1].at);
      due[1].run();
      await flush();
    }
    time = end;
    await flush();
  };
  return { timers: fake, now: () => time, advance, flush, pending: () => timers.size };
};
