// Pure reveal logic for smooth streamed text. No React, no DOM, no timers.
// Streamed text arrives in bursts. The stepper reveals it at a rate that follows the
// backlog: a small backlog drains slowly (no jump), a large one drains faster, up to a cap.

/** The backlog drains in about this many seconds. Larger backlog gives a faster rate. */
export const DRAIN_WINDOW_SECONDS = 0.2;
/** Slowest rate, so a tiny backlog still settles. */
export const MIN_CHARS_PER_SECOND = 40;
/** Fastest rate, so a huge burst is bounded and never snaps in. */
export const MAX_CHARS_PER_SECOND = 2400;
/** A frame after a long pause (hidden tab) counts as at most this long. */
export const MAX_FRAME_SECONDS = 0.05;
/** At most about 30 React commits per second. */
export const MIN_EMIT_INTERVAL_MS = 32;
/** A cut moves back to a word start only when the word start is this close. */
const WORD_LOOKBACK = 24;
/** A link is held whole only when it is shorter than this. */
const LINK_MAX = 400;
const LINE_WINDOW = 500;

export interface RevealState {
  /** Revealed length as a float. */
  shown: number;
  /** Time of the last frame in ms. 0 means a fresh burst. */
  lastFrameAt: number;
  /** Time of the last commit in ms. 0 means no commit yet in this burst. */
  lastEmitAt: number;
}

export const createRevealState = (shown: number): RevealState => ({
  shown,
  lastFrameAt: 0,
  lastEmitAt: 0,
});

export interface RevealStep {
  /** New length to show, or null when no commit is due. */
  emitCount: number | null;
  /** True when everything that arrived is shown. The loop can sleep. */
  done: boolean;
}

/** Move the reveal one frame forward. Mutates `state`. Never goes past `targetLength`. */
export function stepReveal(
  state: RevealState,
  nowMs: number,
  text: string,
  emittedCount: number,
): RevealStep {
  const targetLength = text.length;
  const dt = state.lastFrameAt
    ? Math.min(Math.max(nowMs - state.lastFrameAt, 0) / 1000, MAX_FRAME_SECONDS)
    : 0;
  state.lastFrameAt = nowMs;
  if (state.shown > targetLength) state.shown = targetLength;

  const backlog = targetLength - state.shown;
  if (backlog <= 0) {
    state.lastFrameAt = 0;
    return { emitCount: null, done: true };
  }
  const rate = Math.min(
    MAX_CHARS_PER_SECOND,
    Math.max(MIN_CHARS_PER_SECOND, backlog / DRAIN_WINDOW_SECONDS),
  );
  state.shown = Math.min(targetLength, state.shown + rate * dt);

  const done = state.shown >= targetLength;
  const next = done ? targetLength : safeCut(text, Math.floor(state.shown));
  const due =
    next > emittedCount &&
    (done || state.lastEmitAt === 0 || nowMs - state.lastEmitAt >= MIN_EMIT_INTERVAL_MS);
  if (due) state.lastEmitAt = nowMs;
  if (done) state.lastFrameAt = 0;
  return { emitCount: due ? next : null, done };
}

const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;
const isSpace = (c: number) => c === 32 || c === 10 || c === 9 || c === 13;
// Zero width joiner, variation selectors, combining marks: they bind to the char before.
const bindsBack = (c: number) =>
  c === 0x200d || (c >= 0xfe00 && c <= 0xfe0f) || (c >= 0x300 && c <= 0x36f);

/**
 * Choose where to cut `text` so the prefix is safe to render as Markdown.
 * Result is in [0, n], never past `n`, so text that has not been reached stays hidden.
 * Rules: no split of a surrogate pair or an emoji sequence; prefer a word start;
 * an open code fence line, a half link or a half image is not cut in the middle.
 */
export function safeCut(text: string, n: number): number {
  let cut = Math.max(0, Math.min(n, text.length));
  if (cut === text.length) return cut;

  // Link or image in progress on the current line: hold back to its start.
  const lineStart = text.lastIndexOf("\n", cut - 1) + 1;
  // Only the last LINE_WINDOW chars of a line are read, so a very long line costs the same.
  const from = Math.max(lineStart, cut - LINE_WINDOW);
  const line = text.slice(from, cut);
  const open = line.lastIndexOf("[");
  if (open >= 0 && cut - (from + open) < LINK_MAX) {
    const tail = line.slice(open);
    const half =
      !tail.includes("]") ||
      /^\[[^\]]*\]\([^)]*$/.test(tail) ||
      (/^\[[^\]]*\]$/.test(tail) && text[cut] === "(");
    if (half) {
      const start = from + open;
      return start > 0 && text[start - 1] === "!" ? start - 1 : start;
    }
  }
  // Fence marker line in progress (language word not finished): hold back to the line start.
  if (
    from === lineStart &&
    /^ {0,3}(?:`{3,}|~{3,})[^`\n]*$/.test(line) &&
    text.indexOf("\n", cut) !== -1
  ) {
    return lineStart;
  }

  // Word start.
  if (!isSpace(text.charCodeAt(cut - 1)) && !isSpace(text.charCodeAt(cut))) {
    for (let i = cut - 1; i > cut - WORD_LOOKBACK && i > 0; i--) {
      if (isSpace(text.charCodeAt(i - 1))) {
        cut = i;
        break;
      }
    }
  }
  // Grapheme: do not split a pair or a joined sequence.
  while (cut > 0 && cut < text.length) {
    const c = text.charCodeAt(cut);
    if (isLow(c) || bindsBack(c) || text.charCodeAt(cut - 1) === 0x200d) cut--;
    else break;
  }
  return cut;
}
