// Finds the assistant answer to read aloud after a Talk turn.

export interface TurnItemLike {
  readonly id: string;
  readonly type: string;
  readonly text?: string;
  readonly streaming?: boolean;
}

export function assistantIds(items: readonly TurnItemLike[]): Set<string> {
  return new Set(items.filter((item) => item.type === "assistant_message").map((item) => item.id));
}

/**
 * The last assistant message that was not there when the question was sent, once nothing is
 * streaming any more. Returns null while the answer is still coming.
 */
export function pickFinishedReply(
  items: readonly TurnItemLike[],
  baseline: ReadonlySet<string>,
): { readonly id: string; readonly text: string } | null {
  if (items.some((item) => (item.type === "assistant_message" || item.type === "reasoning") && item.streaming))
    return null;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.type !== "assistant_message" || baseline.has(item.id)) continue;
    const text = item.text?.trim() ?? "";
    if (text) return { id: item.id, text };
  }
  return null;
}

/** Holds the watch state for one turn: items arrive from the thread projection. */
export class ReplyWatch {
  private items: readonly TurnItemLike[] = [];
  private baseline: Set<string> | null = null;
  private onChange: (() => void) | undefined;

  /** The projection changed. */
  update(items: readonly TurnItemLike[]) {
    this.items = items;
    this.onChange?.();
  }

  /** Called when a question is sent: older answers are not the reply. */
  markSent() {
    this.baseline = assistantIds(this.items);
  }

  /**
   * Resolves with the reply text once it has stayed unchanged for `settleMs`. Tool calls between
   * two messages keep the watch open until the last message is stable.
   */
  wait(
    signal: AbortSignal,
    settleMs: number,
    timers: { set: (fn: () => void, ms: number) => unknown; clear: (h: unknown) => void },
  ): Promise<string | null> {
    return new Promise((resolve) => {
      let settle: unknown;
      let key = "";
      const done = (value: string | null) => {
        timers.clear(settle);
        this.onChange = undefined;
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      };
      const onAbort = () => done(null);
      const check = () => {
        const reply = pickFinishedReply(this.items, this.baseline ?? new Set());
        const next = reply ? `${reply.id}:${reply.text.length}` : "";
        if (next === key) return;
        key = next;
        timers.clear(settle);
        if (reply) settle = timers.set(() => done(reply.text), settleMs);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.onChange = check;
      check();
    });
  }
}
