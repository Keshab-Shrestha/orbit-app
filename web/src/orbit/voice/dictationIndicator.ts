import type { IndicatorPhase } from "./nativeBridge";
import type { VoiceNotice, VoiceState } from "./voiceLoop";
import { COPIED_REASONS } from "./voiceNotices";

/** The state to show over the app in front. Only Dictate types there. Sound proves that the microphone is open. */
export function dictationPhase(voice: Pick<VoiceState, "mode" | "phase" | "peak">): IndicatorPhase {
  if (voice.mode !== "dictate") return "hidden";
  switch (voice.phase) {
    case "listening":
      return voice.peak > 0 ? "listening" : "preparing";
    case "transcribing":
    case "thinking":
      return "transcribing";
    case "error":
      return "failed";
    default:
      return "hidden";
  }
}

/** The result to show when a dictation ends without typing. Null: nothing to say. */
export function noticePhase(notice: VoiceNotice): IndicatorPhase | null {
  switch (notice.kind) {
    case "too_short":
    case "tts_missing":
      return null;
    case "too_quiet":
    case "empty_transcript":
      return "unheard";
    case "insert_failed":
      return COPIED_REASONS.has(notice.detail ?? "") ? "copied" : "failed";
    default:
      return "failed";
  }
}
