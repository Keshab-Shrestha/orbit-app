// Browser fallback of the chord recorder (the native helper does the real job). Pure: the UI feeds it key events
// with a time in milliseconds and ticks. Same rules and timing as the helper (grammar v2, ADR-041):
//   hold  mode: the tokens held at the peak (up to 4), ended by the first release.
//   tap   mode: presses of ONE token with the tap timing; ended 700 ms after the last release.
//   auto  mode: a hold when a second token joins or one token is held 300 ms; a quick tap switches to tap counting.
// A plain browser tab cannot see Fn. Esc cancels. The result is always parsed by `parseChord` (the canonical path).

import { MAX_HOLD_TOKENS, TAP_COUNT_MAX, parseChord } from "./chords";
import type { CaptureMode } from "./nativeBridge";

/** Timing, the same values as `Timing` in `TapCounter.swift`. */
export const TAP_MAX_PRESS_MS = 300; // a press shorter than this is a tap
export const TAP_MAX_GAP_MS = 350; // the next press must come less than this after the last release
export const CAPTURE_TAP_END_MS = 700; // a tap sequence ends this long after the last release
export const CAPTURE_HOLD_AFTER_MS = 300; // auto mode: one token held this long is a hold

export type { CaptureMode };
export const CAPTURE_MODES: readonly CaptureMode[] = ["hold", "tap", "auto"];

const MODIFIER_TOKENS: Readonly<Record<string, string>> = {
  ControlLeft: "leftCtrl",
  ControlRight: "rightCtrl",
  AltLeft: "leftOpt",
  AltRight: "rightOpt",
  MetaLeft: "leftCmd",
  MetaRight: "rightCmd",
  ShiftLeft: "leftShift",
  ShiftRight: "rightShift",
  Fn: "fn", // Browsers rarely report Fn; kept for the few that do.
};
const NAMED_KEYS: Readonly<Record<string, string>> = {
  Space: "space",
  Tab: "tab",
  Enter: "return",
  Backspace: "delete",
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
  Minus: "minus",
  Equal: "equals",
  Comma: "comma",
  Period: "period",
  Slash: "slash",
  Semicolon: "semicolon",
  Quote: "quote",
  Backslash: "backslash",
  BracketLeft: "bracketleft",
  BracketRight: "bracketright",
  Backquote: "grave",
};

/** Chord word for a `KeyboardEvent.code`, or null when the chord grammar has no word for it. */
export function codeToToken(code: string): string | null {
  const modifier = MODIFIER_TOKENS[code];
  if (modifier) return modifier;
  const named = NAMED_KEYS[code];
  if (named) return named;
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1]!.toLowerCase();
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1]!;
  const fn = /^F([1-9]|1[0-2])$/.exec(code);
  return fn ? `f${fn[1]}` : null;
}

/** `rightOpt` -> `opt`. Both sides of one modifier are one token in a hold. */
const family = (token: string) => token.replace(/^(?:left|right)(Ctrl|Opt|Shift|Cmd)$/, (_, name: string) => name.toLowerCase());

/** The tokens of the codes held now, one per modifier family and one per key (both sides of a modifier give no side). */
export function tokensOfCodes(codes: readonly string[]): string[] {
  const groups = new Map<string, string[]>();
  for (const code of codes) {
    const token = codeToToken(code);
    if (!token) continue;
    const key = family(token);
    groups.set(key, [...(groups.get(key) ?? []), token]);
  }
  return [...groups.entries()].map(([key, list]) => (list.length > 1 ? key : list[0]!));
}

export interface CaptureState {
  readonly mode: CaptureMode;
  /** `open`: auto mode, not decided yet. */
  readonly kind: "open" | "hold" | "tap";
  /** Codes down now, in press order. */
  readonly held: readonly string[];
  /** Hold kind: the tokens at the peak. */
  readonly peak: readonly string[];
  /** Time of the press that is down now (open and tap kinds), else null. */
  readonly downAt: number | null;
  readonly tapToken: string | null;
  readonly tapCount: number;
  readonly lastRelease: number;
  /** The last press of the sequence was held (`+hold`). */
  readonly holdLast: boolean;
}

export const captureStart = (mode: CaptureMode = "auto"): CaptureState => ({
  mode,
  kind: mode === "auto" ? "open" : mode,
  held: [],
  peak: [],
  downAt: null,
  tapToken: null,
  tapCount: 0,
  lastRelease: Number.NEGATIVE_INFINITY,
  holdLast: false,
});

export type CaptureEvent =
  | { readonly type: "down" | "up"; readonly code: string; readonly at: number }
  | { readonly type: "tick"; readonly at: number };

export type CaptureOutcome =
  | { readonly kind: "captured"; readonly chord: string }
  | { readonly kind: "cancelled" }
  /** Keys that cannot make a chord. The capture goes on. */
  | { readonly kind: "rejected"; readonly reason: string }
  /** The sequence ended on one tap. The capture starts again. */
  | { readonly kind: "singleTap" };

export interface CaptureStep {
  readonly state: CaptureState;
  /** Set when the capture is over or refused. */
  readonly outcome?: CaptureOutcome;
  /** A tap completed (count 1 to 6) or the count started again (count 0). */
  readonly tap?: { readonly count: number; readonly token: string };
  /** A non-fatal notice: a 5th key in a hold, or a 7th tap. */
  readonly notice?: "capture_too_many";
}

/** The key caps held now, in canonical order where the keys make a chord. */
export function capsOfState(state: CaptureState): string[] {
  const tokens = tokensOfCodes(state.held);
  const parsed = parseChord(tokens.join("+"));
  return parsed.ok ? parsed.chord.tokens.map((token) => token.name) : tokens;
}

function finish(text: string, mode: CaptureMode): CaptureStep {
  const parsed = parseChord(text);
  return {
    state: captureStart(mode),
    outcome: parsed.ok ? { kind: "captured", chord: parsed.chord.canonical } : { kind: "rejected", reason: parsed.message },
  };
}

function onDown(state: CaptureState, code: string, at: number): CaptureStep {
  if (code === "Escape") return { state, outcome: { kind: "cancelled" } };
  const token = codeToToken(code);
  if (!token) return { state, outcome: { kind: "rejected", reason: "That key is not supported in a chord." } };
  if (state.held.includes(code)) return { state }; // key repeat
  const before = tokensOfCodes(state.held);
  const held = [...state.held, code];
  const now = tokensOfCodes(held);
  const joined = now.length > before.length;

  if (state.kind === "hold" || (state.kind === "open" && before.length > 0 && joined) || (state.kind === "tap" && state.mode === "auto" && before.length > 0 && joined)) {
    if (now.length > MAX_HOLD_TOKENS) return { state, notice: "capture_too_many" };
    const peak = now.length >= state.peak.length ? now : state.peak;
    return { state: { ...state, kind: "hold", held, peak, downAt: null, tapToken: null, tapCount: 0 } };
  }
  if (state.kind === "open") return { state: { ...state, held, downAt: at } };

  // Tap kind.
  if (state.tapToken !== token) {
    return { state: { ...state, held, downAt: at, tapToken: token, tapCount: 0, holdLast: false }, tap: { count: 0, token } };
  }
  const restarted = state.tapCount > 0 && at - state.lastRelease >= TAP_MAX_GAP_MS;
  if (!restarted && state.tapCount >= TAP_COUNT_MAX) return { state, notice: "capture_too_many" };
  return {
    state: { ...state, held, downAt: at, tapCount: restarted ? 0 : state.tapCount, holdLast: false },
    ...(restarted ? { tap: { count: 0, token } } : {}),
  };
}

function onUp(state: CaptureState, code: string, at: number): CaptureStep {
  if (!state.held.includes(code)) return { state }; // a key held before the capture began
  const held = state.held.filter((item) => item !== code);
  if (state.kind === "hold") return finish(state.peak.join("+"), state.mode);
  if (held.length > 0) return { state: { ...state, held } };
  const token = codeToToken(code)!;
  if (state.downAt === null) return { state: { ...state, held } };
  const long = at - state.downAt >= (state.kind === "open" ? CAPTURE_HOLD_AFTER_MS : TAP_MAX_PRESS_MS);
  if (state.kind === "open") {
    if (long) return finish(token, state.mode);
    return { state: { ...state, kind: "tap", held, downAt: null, tapToken: token, tapCount: 1, lastRelease: at, holdLast: false }, tap: { count: 1, token } };
  }
  if (state.tapToken !== token) return { state: { ...state, held, downAt: null } };
  const count = state.tapCount + 1;
  return { state: { ...state, held, downAt: null, tapCount: count, lastRelease: at, holdLast: long }, tap: { count, token } };
}

function onTick(state: CaptureState, at: number): CaptureStep {
  if (state.kind === "open" && state.held.length > 0 && state.downAt !== null && at - state.downAt >= CAPTURE_HOLD_AFTER_MS)
    return { state: { ...state, kind: "hold", peak: tokensOfCodes(state.held), downAt: null } };
  const waiting = state.kind === "tap" && state.tapCount > 0 && state.downAt === null && state.held.length === 0;
  if (!waiting || at - state.lastRelease < CAPTURE_TAP_END_MS) return { state };
  if (state.tapCount < 2) return { state: captureStart(state.mode), outcome: { kind: "singleTap" } };
  return finish(`${state.tapToken}*${state.tapCount}${state.holdLast ? "+hold" : ""}`, state.mode);
}

export function captureStep(state: CaptureState, event: CaptureEvent): CaptureStep {
  switch (event.type) {
    case "down":
      return onDown(state, event.code, event.at);
    case "up":
      return onUp(state, event.code, event.at);
    case "tick":
      return onTick(state, event.at);
  }
}
