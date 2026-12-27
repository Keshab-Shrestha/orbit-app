import * as Effect from "effect/Effect";

import type { LayaClient } from "../decision/layaClient.ts";
import type { ComputerOutcome } from "./ComputerClient.ts";
import { checkScreen, warningFor } from "./ScreenGuard.ts";

// ADR-175. The state of the screen guard: which sessions are tainted, and the check of one look. The hub gets `tainted: true` for a tainted session on
// every later input: typing asks the owner again and task allows end. The hint can only raise suspicion. The set is bounded, and an id leaves it at Halt.

const MAX_TAINTED_SESSIONS = 200;

export interface ScreenGuard {
  /**
   * The warning line for one look, or an empty string. `guardOn` is the owner's setting. Laya missing, slow or wrong means no check: the look goes
   * on as it was, and the cause goes to the server log. A suspicious or hostile score taints the session.
   */
  readonly warning: (guardOn: Effect.Effect<boolean>, sessionId: string, outcome: ComputerOutcome, strict?: boolean) => Effect.Effect<string>;
  readonly isTainted: (sessionId: string) => boolean;
  readonly forget: (sessionId: string) => void;
}

export function createScreenGuard(predict: LayaClient["predict"]): ScreenGuard {
  const tainted = new Set<string>();
  const markTainted = (sessionId: string): void => {
    if (tainted.size >= MAX_TAINTED_SESSIONS) {
      const oldest = tainted.values().next().value;
      if (oldest !== undefined) tainted.delete(oldest);
    }
    tainted.add(sessionId);
  };

  const warning: ScreenGuard["warning"] = Effect.fn("computer.screenWarning")(function* (guardOn, sessionId, outcome, strict = false) {
    if (outcome.kind !== "reply" || outcome.reply.ok !== true) return "";
    if (!(yield* guardOn)) return "";
    let failure: unknown;
    const verdict = yield* Effect.promise(() => checkScreen(outcome.reply, predict, { onError: (cause) => (failure = cause) }));
    if (failure !== undefined) yield* Effect.logWarning("screen guard did not check this look", failure);
    if (strict && verdict.level === "unchecked") return "Screen check unavailable";
    if (verdict.level === "suspicious" || verdict.level === "hostile") markTainted(sessionId);
    return warningFor(verdict);
  });

  return { warning, isTainted: (sessionId) => tainted.has(sessionId), forget: (sessionId) => void tainted.delete(sessionId) };
}
