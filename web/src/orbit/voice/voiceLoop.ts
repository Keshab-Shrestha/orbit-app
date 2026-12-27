// Pure state machine of the voice loop. No timers, no DOM, no audio: the controller runs the effects.
// Rules come from the old app's voice-loop.ts (ADR-010): hold to talk, too_short, too_quiet, 120 s limit.

export type VoiceMode = "talk" | "dictate" | "command";
export type VoicePhase = "idle" | "listening" | "transcribing" | "thinking" | "speaking" | "error";

/** Shorter holds are accidental presses. */
export const MIN_HOLD_MS = 300;
/** Longest recording. The loop stops listening and transcribes what it has. */
export const MAX_RECORDING_MS = 120_000;
/** Loudest level (0 to 1, the capture meter) below which a recording counts as silence. */
export const QUIET_LEVEL_FLOOR = 0.015;
/** Time allowed for speech to text. */
export const STT_TIMEOUT_MS = 15_000;

export type VoiceNoticeKind =
  | "too_short"
  | "too_quiet"
  | "empty_transcript"
  | "model_missing"
  | "setup_needed"
  | "stt_failed"
  | "stt_timeout"
  | "insert_failed"
  | "tts_missing"
  | "send_failed";

export type VoiceNotice = { readonly kind: VoiceNoticeKind; readonly detail?: string };

export interface VoiceState {
  readonly delivery?: "sending" | "waiting";
  readonly caption?: string;
  readonly phase: VoicePhase;
  readonly mode: VoiceMode | null;
  readonly startedAt: number;
  readonly peak: number;
  /** Latest level for the meter. */
  readonly level: number;
  readonly error: string | null;
}

export type VoiceEvent =
  | { readonly type: "holdDown"; readonly mode: VoiceMode; readonly at: number }
  | { readonly type: "holdUp"; readonly at: number }
  | { readonly type: "holdCancel" }
  | { readonly type: "level"; readonly value: number }
  | { readonly type: "silence"; readonly at: number }
  | { readonly type: "tick"; readonly at: number }
  | { readonly type: "captureFailed"; readonly message: string; readonly notice: VoiceNoticeKind }
  | { readonly type: "transcript"; readonly text: string }
  | { readonly type: "sending" }
  | { readonly type: "sendAccepted" }
  | { readonly type: "sendFailed"; readonly message: string }
  | { readonly type: "replyStarted" }
  | { readonly type: "replyFinished"; readonly text: string | null; readonly speak: boolean }
  | { readonly type: "dictated" }
  | { readonly type: "speechFinished" }
  | { readonly type: "abort" }
  | { readonly type: "dismissError" };

export type VoiceEffect =
  | { readonly type: "startCapture" }
  | { readonly type: "finishCapture" }
  | { readonly type: "cancelCapture" }
  | { readonly type: "stopSpeech" }
  | { readonly type: "abortTurn" }
  | { readonly type: "deliverTalk"; readonly text: string }
  | { readonly type: "deliverDictate"; readonly text: string }
  | { readonly type: "speak"; readonly text: string }
  | { readonly type: "notice"; readonly notice: VoiceNotice };

export const INITIAL_VOICE_STATE: VoiceState = {
  phase: "idle",
  mode: null,
  startedAt: 0,
  peak: 0,
  level: 0,
  error: null,
};

export interface Transition {
  readonly state: VoiceState;
  readonly effects: readonly VoiceEffect[];
}

const stay = (state: VoiceState): Transition => ({ state, effects: [] });
const idle = (effects: readonly VoiceEffect[] = []): Transition => ({
  state: INITIAL_VOICE_STATE,
  effects,
});

const stopListening = (state: VoiceState, at: number): Transition => {
  const held = at - state.startedAt;
  if (held < MIN_HOLD_MS)
    return idle([{ type: "cancelCapture" }, { type: "notice", notice: { kind: "too_short" } }]);
  if (state.peak < QUIET_LEVEL_FLOOR)
    return idle([{ type: "cancelCapture" }, { type: "notice", notice: { kind: "too_quiet" } }]);
  return { state: { ...state, phase: "transcribing", level: 0 }, effects: [{ type: "finishCapture" }] };
};

/** Everything that can end the current turn early, whatever phase it is in. */
const abortAll: readonly VoiceEffect[] = [
  { type: "cancelCapture" },
  { type: "stopSpeech" },
  { type: "abortTurn" },
];

export function reduceVoice(state: VoiceState, event: VoiceEvent): Transition {
  switch (event.type) {
    case "holdDown": {
      const starting: VoiceState = {
        phase: "listening",
        mode: event.mode,
        startedAt: event.at,
        peak: 0,
        level: 0,
        error: null,
      };
      if (state.phase === "idle" || state.phase === "error")
        return { state: starting, effects: [{ type: "startCapture" }] };
      // Barge-in: a new hold while the answer is read or awaited ends it and listens.
      if (state.phase === "speaking" || state.phase === "thinking")
        return {
          state: starting,
          effects: [{ type: "stopSpeech" }, { type: "abortTurn" }, { type: "startCapture" }],
        };
      return stay(state); // already listening or transcribing
    }
    case "holdUp":
    case "silence":
    case "tick": {
      if (state.phase !== "listening") return stay(state);
      if (event.type === "tick" && event.at - state.startedAt < MAX_RECORDING_MS) return stay(state);
      return stopListening(state, event.at);
    }
    case "holdCancel":
    case "abort":
      return state.phase === "idle" ? stay(state) : idle(abortAll);
    case "level":
      if (state.phase === "speaking") return stay({ ...state, level: event.value });
      return state.phase === "listening"
        ? stay({ ...state, level: event.value, peak: Math.max(state.peak, event.value) })
        : stay(state);
    case "captureFailed":
      if (state.phase !== "listening" && state.phase !== "transcribing") return stay(state);
      if (event.notice === "model_missing" || event.notice === "setup_needed")
        return idle([{ type: "cancelCapture" }, { type: "notice", notice: { kind: event.notice } }]);
      return {
        state: { ...INITIAL_VOICE_STATE, phase: "error", mode: state.mode, error: event.message },
        effects: [{ type: "cancelCapture" }, { type: "notice", notice: { kind: event.notice } }],
      };
    case "transcript": {
      if (state.phase !== "transcribing" || !state.mode) return stay(state);
      const text = event.text.trim();
      if (!text) return idle([{ type: "notice", notice: { kind: "empty_transcript" } }]);
      if (state.mode === "dictate")
        return { state: { ...state, phase: "thinking" }, effects: [{ type: "deliverDictate", text }] };
      return { state: { ...state, phase: "thinking", caption: text }, effects: [{ type: "deliverTalk", text }] };
    }
    case "dictated":
      return state.phase === "thinking" && state.mode === "dictate" ? idle() : stay(state);
    case "sending":
    case "sendAccepted":
    case "replyStarted":
      return state.phase === "thinking" && state.mode === "talk"
        ? {state:{...state,delivery:event.type === "sending" ? "sending" : "waiting"},effects:[]}
        : stay(state);
    case "sendFailed":
      return state.phase === "thinking"
        ? {
            state: { ...INITIAL_VOICE_STATE, phase: "error", mode: state.mode, error: event.message },
            effects: [{ type: "notice", notice: { kind: "send_failed", detail: event.message } }],
          }
        : stay(state);
    case "replyFinished":
      if (state.phase !== "thinking" || state.mode === "dictate") return stay(state);
      if (event.speak && event.text?.trim())
        return {
          state: { ...state, phase: "speaking", caption: event.text },
          effects: [{ type: "speak", text: event.text }],
        };
      return idle();
    case "speechFinished":
      return state.phase === "speaking" ? idle() : stay(state);
    case "dismissError":
      return state.phase === "error" ? idle() : stay(state);
  }
}
