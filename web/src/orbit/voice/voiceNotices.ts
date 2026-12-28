import type { VoiceNotice } from "./voiceLoop";

export interface NoticeText {
  readonly title: string;
  readonly description?: string;
  readonly type: "info" | "warning" | "error";
  /** Offer a button that opens Voice settings. */
  readonly settingsLink?: boolean;
}

/** Reasons after which the helper left the text on the clipboard. */
export const COPIED_REASONS: ReadonlySet<string> = new Set(["secure_field", "no_accessibility", "modifiers_held", "paste_failed"]);

const INSERT_REASONS: Readonly<Record<string, string>> = {
  secure_field: "The front app has a password field focused. Orbit does not type there. The text is on the clipboard.",
  no_accessibility: "Orbit needs Accessibility to type into other apps. The text is on the clipboard.",
  modifiers_held: "The shortcut keys were still down. The text is on the clipboard: press ⌘V.",
  paste_failed: "The front app did not take the text. The text is on the clipboard: press ⌘V.",
  native_absent: "Typing into other apps needs the Orbit app.",
  timeout: "The Orbit app did not answer in time.",
  bridge_closed: "The Orbit app is not connected.",
  no_field: "No text field has focus.",
};

/** Words for each notice. Never contains the transcript. */
export function noticeText(notice: VoiceNotice): NoticeText | null {
  switch (notice.kind) {
    case "too_short":
      return { type: "info", title: "Hold longer to talk" };
    case "too_quiet":
      return { type: "info", title: "Did not hear anything", description: "Check the microphone in Settings, Voice." };
    case "empty_transcript":
      return { type: "info", title: "No words heard" };
    case "model_missing":
      return { type: "warning", title: "Voice model not installed", description: "Download a speech model first.", settingsLink: true };
    case "setup_needed":
      return { type: "warning", title: "Voice is not set up", description: "Choose where speech is transcribed.", settingsLink: true };
    case "stt_timeout":
      return { type: "error", title: "Transcription took too long", description: "Try a shorter message." };
    case "stt_failed":
      return { type: "error", title: "Could not transcribe", settingsLink: true };
    case "send_failed":
      return { type: "error", title: "Could not send the message", ...(notice.detail ? { description: notice.detail } : {}) };
    case "insert_failed":
      return {
        type: "warning",
        title: "Could not type the text",
        description: INSERT_REASONS[notice.detail ?? ""] ?? "The text was not inserted.",
      };
    case "tts_missing":
      return { type: "info", title: "Answers are not read aloud", description: "Download the voice pack in Settings, Voice.", settingsLink: true };
  }
}
