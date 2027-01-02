import { useLayoutEffect, useRef, useState } from "react";
import { useDeadlinePassed } from "../../hooks/useDeadline";
import type { WorkEntryIconName } from "./TimelineToolActivityIcon";

/** A step stays on screen at least this long, so that the owner can read it. */
const MIN_SHOWN_MS = 1_000;
/** "Thinking" between two steps only flickers, so it shows after this wait. */
const QUIET_DELAY_MS = 1_000;
/** The row of the live step is replaced when its kind changes. The new row takes over in this time. */
const HANDOVER_MS = 100;

export interface ShownStep {
  readonly key: string;
  readonly icon: WorkEntryIconName;
  readonly title: string;
  readonly body?: string | undefined;
  readonly isCode: boolean;
  readonly more: number;
  /** A pause between steps, not a step. */
  readonly quiet: boolean;
}

interface Held {
  readonly step: ShownStep;
  readonly shownAt: number;
  readonly quietSince: number | null;
  readonly until: number;
}

const show = (step: ShownStep, now: number): Held => ({
  step,
  shownAt: now,
  quietSince: null,
  until: now + MIN_SHOWN_MS,
});

const isSame = (a: ShownStep, b: ShownStep) =>
  a.icon === b.icon && a.title === b.title && a.body === b.body && a.isCode === b.isCode && a.more === b.more;

/** Keep the shown step until its time ends, then go to the newest one. Steps between are skipped. */
function nextHeld(held: Held | null, step: ShownStep, passed: boolean, now: number): Held {
  if (held === null) return show(step, now);
  if (held.step.key === step.key) {
    return held.quietSince === null && isSame(held.step, step)
      ? held
      : { ...held, step, quietSince: null, until: held.shownAt + MIN_SHOWN_MS };
  }
  const quietSince = step.quiet && !held.step.quiet ? (held.quietSince ?? now) : null;
  const until = Math.max(
    held.shownAt + MIN_SHOWN_MS,
    quietSince === null ? 0 : quietSince + QUIET_DELAY_MS,
  );
  if (now >= until || (passed && until === held.until)) return show(step, now);
  return quietSince === held.quietSince && until === held.until
    ? held
    : { ...held, quietSince, until };
}

let last: { chat: string; held: Held; owner: object; leftAt: number | null } | null = null;

/**
 * The step to show for a chat. Each step stays readable for a second.
 * Adapted from J3 Code (MIT), `activiteLisible`.
 */
export function useHeldStep(chat: string, step: ShownStep): ShownStep {
  const owner = useRef({}).current;
  const [held, setHeld] = useState<Held>(() => {
    const now = Date.now();
    const isFresh =
      last?.chat === chat && (last.leftAt === null || now - last.leftAt < HANDOVER_MS);
    return nextHeld(isFresh && last ? last.held : null, step, false, now);
  });
  const passed = useDeadlinePassed(held.until);
  const next = nextHeld(held, step, passed, Date.now());
  if (next !== held) setHeld(next);

  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- hands the shown step to the row that replaces this one
  useLayoutEffect(() => {
    last = { chat, held: next, owner, leftAt: null };
    return () => {
      if (last?.owner === owner) last = { ...last, leftAt: Date.now() };
    };
  }, [chat, next, owner]);

  return next.step;
}
