import type {
  OrchestrationV2ProviderThread as Thread,
  OrchestrationV2Run as Run,
  OrchestrationV2RunAttempt as Attempt,
} from "@orbit/contracts";

// Never borrow a native session from a different provider row, fork or agent.
// A missing reference can be repaired only from the immediately preceding
// completed attempt on this binding, before any provider input is sent.
export function sessionFromAttempt(
  thread: Thread,
  run: Run,
  runs: readonly Run[],
  attempts: readonly Attempt[],
): Thread {
  if (
    thread.nativeThreadRef ||
    thread.ownerNodeId ||
    thread.forkedFrom ||
    thread.appThreadId !== run.threadId ||
    run.freshContext ||
    thread.id !== run.providerThreadId ||
    thread.providerInstanceId !== run.providerInstanceId ||
    !["idle", "not_loaded"].includes(thread.status) ||
    !["codex", "claudeAgent"].includes(thread.driver)
  )
    return thread;
  const last = runs.findLast((r) => r.ordinal < run.ordinal && r.providerThreadId === thread.id);
  if (
    !last ||
    last.status !== "completed" ||
    last.threadId !== thread.appThreadId ||
    last.providerInstanceId !== thread.providerInstanceId ||
    (thread.firstRunOrdinal !== null && last.ordinal < thread.firstRunOrdinal) ||
    runs.some((r) => r.freshContext && r.ordinal > last.ordinal && r.ordinal <= run.ordinal)
  )
    return thread;
  const source = attempts.find((a) => a.id === last.activeAttemptId && a.runId === last.id);
  if (
    !source?.nativeThreadId?.trim() ||
    source.status !== "completed" ||
    source.providerInstanceId !== thread.providerInstanceId ||
    source.providerThreadId !== thread.id ||
    attempts.some(
      (a) => a.runId === run.id && a.nativeThreadId && a.nativeThreadId !== source.nativeThreadId,
    )
  )
    return thread;
  return {
    ...thread,
    nativeThreadRef: { nativeId: source.nativeThreadId, driver: thread.driver, strength: "strong" },
  };
}

export function matchesSession(expected: Thread, actual: Thread) {
  return (
    actual.id === expected.id &&
    actual.driver === expected.driver &&
    actual.appThreadId === expected.appThreadId &&
    actual.ownerNodeId === expected.ownerNodeId &&
    actual.providerInstanceId === expected.providerInstanceId &&
    actual.nativeThreadRef?.driver === expected.nativeThreadRef?.driver &&
    actual.nativeThreadRef?.nativeId === expected.nativeThreadRef?.nativeId
  );
}

// Do not exchange a temporarily unreachable conversation for a blank session.
export function resumeUnavailable(error: unknown): boolean {
  let current = error;
  for (let i = 0; i < 5 && current; i++) {
    if (typeof current !== "object") break;
    const e = current as {
      code?: unknown;
      status?: unknown;
      cause?: unknown;
      requiresSignIn?: boolean;
    };
    if (
      e.requiresSignIn ||
      [401, 403, 408, 429, 500, 502, 503, 504].includes(Number(e.status)) ||
      [
        "ECONNRESET",
        "ENETUNREACH",
        "EHOSTUNREACH",
        "ECONNREFUSED",
        "ETIMEDOUT",
        "EAI_AGAIN",
        "ENOTFOUND",
      ].includes(String(e.code))
    )
      return true;
    current = e.cause;
  }
  return false;
}
