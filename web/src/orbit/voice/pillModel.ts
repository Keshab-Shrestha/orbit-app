import type { OrbitStatusTone } from "../ui/StatusDot";
import type { VoiceState } from "./voiceLoop";

export interface PillModel {
  readonly visible: boolean;
  readonly tone: OrbitStatusTone;
  readonly word: string;
  /** Short hint beside the word. */
  readonly hint: string | null;
  /** Bars of the level meter, 0 to 1 each. */
  readonly bars: readonly number[];
}

const WEIGHTS = [0.45, 0.7, 0.9, 1, 0.9, 0.7, 0.45] as const;

export function levelBars(level: number): readonly number[] {
  const clamped = Math.max(0, Math.min(1, level));
  return WEIGHTS.map((w) => Math.max(0.12, clamped * w));
}

/** What the pill shows for a state. The pill is hidden while idle. */
export function pillModel(state: VoiceState): PillModel {
  const dictate = state.mode === "dictate";
  switch (state.phase) {
    case "idle":
      return { visible: false, tone: "idle", word: "Idle", hint: null, bars: levelBars(0) };
    case "listening":
      return { visible: true, tone: "danger", word: "Listening", hint: dictate ? "Dictate. Esc cancels" : state.mode === "command" ? "Tap mic to finish" : "Esc cancels", bars: levelBars(state.level) };
    case "transcribing":
      return { visible: true, tone: "live", word: "Transcribing", hint: null, bars: levelBars(0) };
    case "thinking":
      return { visible: true, tone: "live", word: dictate ? "Typing" : state.delivery === "sending" ? "Sending" : state.delivery === "waiting" ? "Waiting for reply" : "Interpreting", hint: "Esc cancels", bars: levelBars(0) };
    case "speaking":
      return { visible: true, tone: "success", word: "Speaking", hint: "Hold to interrupt. Esc stops", bars: levelBars(state.level) };
    case "error":
      return { visible: true, tone: "danger", word: "Voice error", hint: state.error, bars: levelBars(0) };
  }
}
