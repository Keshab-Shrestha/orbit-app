// @effect-diagnostics globalTimers:off - the supervisor uses one plain timer. A test passes a fake clock.
import { TOKEN_REJECTED } from "./TelegramPoller.ts";

// ADR-105. Keeps the bot up when the owner turned on `autoStart`. It starts the bot after a delay, and it starts the bot
// again with a growing wait when a start fails or the poll ends in `error`. It never retries a rejected token.
// The wait is never shorter than the backoff or the `retry_after` of Telegram.

export const AUTO_START_DELAY_MS = 5_000;
export const BACKOFF_FIRST_MS = 30_000;
export const BACKOFF_MAX_MS = 5 * 60_000;
const WATCH_MS = 5_000;

/** 30 s, 60 s, 120 s, 240 s, then 300 s. `failures` counts from 1. */
export const backoffMs = (failures: number): number =>
  Math.min(BACKOFF_FIRST_MS * 2 ** Math.max(0, failures - 1), BACKOFF_MAX_MS);

export interface SupervisorTimers {
  readonly set: (run: () => void, ms: number) => unknown;
  readonly clear: (handle: unknown) => void;
}

const realTimers: SupervisorTimers = {
  set: (run, ms) => {
    const handle = setTimeout(run, ms);
    handle.unref();
    return handle;
  },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface SupervisorOptions {
  readonly status: () => { readonly state: string; readonly message: string | null };
  /** The `retry_after` of the last failed start, in seconds. Null if none. */
  readonly retryAfterSec: () => number | null;
  /** Starts the bot. Resolves when the start is over. */
  readonly start: (token: string) => Promise<void>;
  /** Null when no token is saved. */
  readonly readToken: () => Promise<string | null>;
  readonly now?: () => number;
  readonly timers?: SupervisorTimers;
}

export const createTelegramSupervisor = (options: SupervisorOptions) => {
  const now = options.now ?? Date.now;
  const timers = options.timers ?? realTimers;
  let active = false;
  let handle: unknown = null;
  let failures = 0;
  // True while the timer is a wait before a retry. False while it is a look at a bot that runs.
  let retrying = false;
  let retryAt: number | null = null;
  let busy = false;

  const clear = () => {
    if (handle !== null) timers.clear(handle);
    handle = null;
  };
  const arm = (ms: number) => {
    clear();
    handle = timers.set(() => void tick(), ms);
  };
  const halt = () => {
    active = false;
    retrying = false;
    retryAt = null;
    failures = 0;
    clear();
  };
  const scheduleRetry = (waitMs: number) => {
    retrying = true;
    retryAt = now() + waitMs;
    arm(waitMs);
  };
  const failed = () => {
    failures += 1;
    const hint = options.retryAfterSec();
    scheduleRetry(Math.max(backoffMs(failures), hint === null ? 0 : hint * 1_000));
  };
  const watch = () => {
    retrying = false;
    retryAt = null;
    arm(WATCH_MS);
  };

  const attempt = async () => {
    const token = await options.readToken();
    if (!active) return;
    if (token === null) return halt();
    await options.start(token);
    if (!active) return;
    const after = options.status();
    if (after.state === "error") return after.message === TOKEN_REJECTED ? halt() : failed();
    failures = 0;
    watch();
  };

  const tick = async () => {
    handle = null;
    if (!active || busy) return;
    busy = true;
    try {
      const current = options.status();
      if (!retrying && (current.state === "running" || current.state === "starting")) {
        failures = 0;
        return watch();
      }
      if (!retrying && current.state === "error") {
        // The poll ended after a good start.
        if (current.message === TOKEN_REJECTED) return halt();
        return failed();
      }
      await attempt();
    } catch {
      // A failed start is a failure like any other. No cause is kept: it could hold text from Telegram.
      if (active) failed();
    } finally {
      busy = false;
      // A pause and a new enable during a start left no timer.
      if (active && handle === null) arm(WATCH_MS);
    }
  };

  return {
    /** Begin to keep the bot up. The first look comes after `delayMs`. */
    enable: (delayMs: number) => {
      active = true;
      failures = 0;
      retrying = false;
      retryAt = null;
      arm(delayMs);
    },
    /** Pause, a clear of the token, or the end of the scope. */
    halt,
    isActive: () => active,
    /** Seconds until the next retry. Null when no retry waits. */
    retryInSec: (): number | null =>
      active && retrying && retryAt !== null ? Math.max(1, Math.ceil((retryAt - now()) / 1_000)) : null,
  };
};

export type TelegramSupervisor = ReturnType<typeof createTelegramSupervisor>;
