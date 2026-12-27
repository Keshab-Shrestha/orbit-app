// The state machine of the chord recorder (ADR-039, ADR-041). Pure: no React, no bridge, no clock.
// The field feeds it events and runs the effect it returns.
//
//   idle -> arming -> listening -> holding -> captured -> saved
//                          |  ^        |          |
//                          v  |        |          |
//                        tapping       |          |       (a live tap counter, ADR-041)
//                          ^           |          |
//                          +-- refused <+---------+  (a refusal keeps listening and keeps the old value)
//
// - arming: the click was made, the helper has not said `captureReady` yet. The browser path skips it.
// - listening: keys are heard; none are held. holding: keys are held (`keys` are the live key caps).
// - tapping: a tap sequence is counted (`tap` has the token and the count). Keys going up do not end it.
// - captured: a chord was heard and it only has warnings. It waits for "Use anyway" or Cancel.
//   A chord with no warning goes straight to saved.
// - saved: the new value is kept; `previous` lets the person Undo.
// - refused: the chord broke a rule (or it was one tap). The old value stays. The recorder keeps listening (effect `restart`).
// The mode (Auto, Hold, Tap) lives in the state and survives every transition. Changing it while keys are heard restarts the capture.
import { macClash } from "./chordClashes";
import {
  BAD_CAPTURE_MODE_MESSAGE,
  SINGLE_TAP_MESSAGE,
  TOO_MANY_KEYS_NOTICE,
  canonicalChord,
  chordLabel,
  conflictOf,
  overlapWarning,
  parseChord,
} from "./chords";
import type { CaptureMode } from "./nativeBridge";

export type RecorderPhase = "idle" | "arming" | "listening" | "holding" | "tapping" | "captured" | "saved" | "refused";

export interface RecorderState {
  readonly phase: RecorderPhase;
  /** What Record listens for. Kept across phases. */
  readonly mode: CaptureMode;
  /** Key caps held now (canonical words such as `rightOpt`). Empty unless holding or tapping. */
  readonly keys: readonly string[];
  /** The tap sequence that is counted now (phase tapping), else null. */
  readonly tap: { readonly token: string; readonly count: number } | null;
  /** The chord that was captured (phase captured) or saved (phase saved). */
  readonly chord: string | null;
  /** The saved value before this chord, for Undo. Set in captured and saved, only when the value changes. */
  readonly previous: string | null;
  /** Warnings the person must accept first (captured). */
  readonly warnings: readonly string[];
  /** A refusal, a timeout or an error, in plain words. Cleared by the next key. */
  readonly message: string | null;
  /** A non-fatal notice ("Up to 4 keys."). Cleared when the keys go up. */
  readonly notice: string | null;
  /** In a refusal for the other row's chord: the chord that "Swap" would give to this row. */
  readonly swap: string | null;
}

export const RECORDER_IDLE: RecorderState = {
  phase: "idle",
  mode: "auto",
  keys: [],
  tap: null,
  chord: null,
  previous: null,
  warnings: [],
  message: null,
  notice: null,
  swap: null,
};

/** What a chord is checked against. `current` is the saved value of this row. */
export interface RecorderContext {
  readonly current: string;
  readonly other: string;
  readonly otherName: string;
}

export type RecorderEvent =
  | { readonly type: "start"; readonly native: boolean }
  | { readonly type: "ready" }
  | { readonly type: "pressed"; readonly keys: readonly string[] }
  /** A tap completed (count 1 to 6) or the count started again (count 0, another token). */
  | { readonly type: "tap"; readonly count: number; readonly token: string }
  /** A non-fatal notice from the helper or the browser path. */
  | { readonly type: "notice"; readonly code: "capture_too_many" }
  /** A chord was heard (native or browser), or a chip was picked. */
  | { readonly type: "captured"; readonly chord: string; readonly ctx: RecorderContext }
  /** The browser path heard keys that cannot make a chord (an unsupported key). It keeps listening. */
  | { readonly type: "rejected"; readonly reason: string }
  /** The capture ended on one tap (`capture_single_tap`). It keeps listening. */
  | { readonly type: "singleTap" }
  | { readonly type: "setMode"; readonly mode: CaptureMode }
  | { readonly type: "useAnyway" }
  | { readonly type: "cancel" }
  | { readonly type: "undo" }
  /** The field swapped this chord with the other row. There is no Undo for a swap. */
  | { readonly type: "swapped"; readonly chord: string }
  | { readonly type: "timeout" }
  | { readonly type: "failed"; readonly code: string }
  /** The helper ended the capture itself (Esc on the keyboard). */
  | { readonly type: "helperCancelled" };

/** What the field must do after the state changed. */
export type RecorderEffect =
  | { readonly kind: "save"; readonly chord: string }
  | { readonly kind: "restore"; readonly chord: string }
  /** Cancel the native capture, if one runs. */
  | { readonly kind: "cancel" }
  /** Start the capture again (after a refusal or a mode change), with the mode in the state. */
  | { readonly kind: "restart" };

export interface RecorderStep {
  readonly state: RecorderState;
  readonly effect?: RecorderEffect;
}

export const TIMEOUT_MESSAGE = "Timed out. Click Record to try again.";

/** Plain words for a helper or bridge error code. */
export function recorderErrorMessage(code: string): string {
  switch (code) {
    case "input_monitoring_denied":
      return "Orbit cannot hear keys yet. Allow Input Monitoring, then click Record.";
    case "native_lost":
    case "bridge_closed":
      return "Orbit lost its key helper. Click Record to try again in a moment.";
    case "no_ready":
      return "The key helper did not answer. Click Record to try again.";
    case "native_absent":
      return "Orbit cannot reach its key helper. Click Record to try again.";
    case "bad_capture_mode":
      return BAD_CAPTURE_MODE_MESSAGE;
    default:
      return "Orbit could not record keys now. Click Record to try again.";
  }
}

/** True while keys are heard: the recorder shows key caps and Esc cancels. */
export const isRecorderActive = (state: RecorderState) =>
  state.phase === "arming" ||
  state.phase === "listening" ||
  state.phase === "holding" ||
  state.phase === "tapping" ||
  state.phase === "refused";

export type Verdict =
  | { readonly kind: "ok" }
  | { readonly kind: "warn"; readonly warnings: readonly string[] }
  | { readonly kind: "refuse"; readonly message: string; readonly swap: string | null };

/** The one validator: grammar, then the other row (same = refuse), then warnings (shadowed, overlap, macOS). */
export function judgeChord(chord: string, ctx: RecorderContext): Verdict {
  const checked = parseChord(chord);
  if (!checked.ok) return { kind: "refuse", message: checked.message, swap: null };
  const other = parseChord(ctx.other);
  if (other.ok && conflictOf(checked.chord, other.chord) === "same")
    return {
      kind: "refuse",
      message: `${chordLabel(checked.chord.canonical)} is already used by ${ctx.otherName}.`,
      swap: checked.chord.canonical,
    };
  const warnings = [macClash(checked.chord.canonical), overlapWarning(checked.chord.canonical, ctx.other, ctx.otherName)].filter(
    (text): text is string => text !== null,
  );
  return warnings.length > 0 ? { kind: "warn", warnings } : { kind: "ok" };
}

const saved = (mode: CaptureMode, chord: string, previous: string | null): RecorderState => ({
  ...RECORDER_IDLE,
  mode,
  phase: "saved",
  chord,
  previous,
});

function step(state: RecorderState, event: RecorderEvent): RecorderStep {
  const base = { ...RECORDER_IDLE, mode: state.mode };
  const idle = (message: string | null = null): RecorderState => ({ ...base, message });
  switch (event.type) {
    case "start":
      return { state: { ...base, phase: event.native ? "arming" : "listening" } };
    case "ready":
      // A refusal keeps its message until the next key.
      return state.phase === "arming" ? { state: { ...state, phase: "listening" } } : { state };
    case "pressed": {
      if (!isRecorderActive(state) || state.phase === "arming") return { state };
      if (event.keys.length > 0) {
        // A tap counter survives the presses of its own sequence. A second token joining makes it a hold.
        if (state.phase === "tapping" && event.keys.length === 1) return { state: { ...state, keys: event.keys } };
        return { state: { ...base, phase: "holding", keys: event.keys, notice: state.notice } };
      }
      // Everything let go. A tap counter and a refusal keep their words until the next key.
      if (state.phase === "refused") return { state };
      if (state.phase === "tapping") return { state: { ...state, keys: [], notice: null } };
      return { state: { ...base, phase: "listening" } };
    }
    case "tap":
      if (!isRecorderActive(state) || state.phase === "arming") return { state };
      if (event.count === 0)
        return { state: { ...base, phase: state.keys.length > 0 ? "holding" : "listening", keys: state.keys } };
      return { state: { ...base, phase: "tapping", keys: state.keys, tap: { token: event.token, count: event.count } } };
    case "notice":
      return isRecorderActive(state) && state.phase !== "arming" ? { state: { ...state, notice: TOO_MANY_KEYS_NOTICE } } : { state };
    case "captured": {
      const parsed = parseChord(event.chord);
      const chord = parsed.ok ? parsed.chord.canonical : event.chord;
      if (chord === canonicalChord(event.ctx.current)) return { state: saved(state.mode, chord, null) };
      const verdict = judgeChord(chord, event.ctx);
      if (verdict.kind === "refuse")
        return {
          state: { ...base, phase: "refused", message: verdict.message, swap: verdict.swap },
          effect: { kind: "restart" },
        };
      if (verdict.kind === "warn")
        return { state: { ...base, phase: "captured", chord, warnings: verdict.warnings, previous: event.ctx.current } };
      return { state: saved(state.mode, chord, event.ctx.current), effect: { kind: "save", chord } };
    }
    case "rejected":
      return { state: { ...base, phase: "refused", message: event.reason } };
    case "singleTap":
      return { state: { ...base, phase: "refused", message: SINGLE_TAP_MESSAGE }, effect: { kind: "restart" } };
    case "setMode":
      if (event.mode === state.mode) return { state };
      // Changing the mode while keys are heard restarts the capture in the new mode.
      return isRecorderActive(state)
        ? { state: { ...base, mode: event.mode, phase: state.phase === "arming" ? "arming" : "listening" }, effect: { kind: "restart" } }
        : { state: { ...state, mode: event.mode } };
    case "useAnyway":
      return state.phase === "captured" && state.chord
        ? { state: saved(state.mode, state.chord, state.previous), effect: { kind: "save", chord: state.chord } }
        : { state };
    case "cancel":
      return isRecorderActive(state) ? { state: base, effect: { kind: "cancel" } } : { state: base };
    case "helperCancelled":
      return { state: base };
    case "undo":
      return state.phase === "saved" && state.previous !== null
        ? { state: base, effect: { kind: "restore", chord: state.previous } }
        : { state: base };
    case "swapped":
      return { state: saved(state.mode, event.chord, null) };
    case "timeout":
      return { state: idle(TIMEOUT_MESSAGE) };
    case "failed":
      return { state: idle(recorderErrorMessage(event.code)) };
  }
}

export function recorderStep(state: RecorderState, event: RecorderEvent): RecorderStep {
  return step(state, event);
}

/** The sentence a screen reader hears when the state changes. `name` is the row ("Talk"). */
export function recorderAnnouncement(state: RecorderState, name: string): string {
  switch (state.phase) {
    case "idle":
      return state.message ?? "";
    case "arming":
      return `${name}: starting.`;
    case "listening":
      return `${name}: press and hold your keys, or tap one key.${state.notice ? ` ${state.notice}` : ""}`;
    case "holding":
      return `${name}: holding ${state.keys.map((key) => chordLabel(key)).join(", ")}.${state.notice ? ` ${state.notice}` : ""}`;
    case "tapping":
      return `${name}: ${state.tap?.count ?? 0} ${state.tap?.count === 1 ? "tap" : "taps"} of ${chordLabel(state.tap?.token ?? "")}.`;
    case "captured":
      return `${name}: ${chordLabel(state.chord ?? "")}. ${state.warnings.join(" ")} Choose Use anyway or Cancel.`;
    case "saved":
      return `${name} saved as ${chordLabel(state.chord ?? "")}.`;
    case "refused":
      return `${state.message ?? "That chord was refused."} Still listening.`;
  }
}
