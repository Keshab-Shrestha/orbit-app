import type { TtsStatus, TtsVoice } from "@orbit/contracts";

export const TEST_VOICE_SENTENCE = "Hello, this is how I sound when I read to you.";
export const OTHER_LANGUAGES_NOTE =
  "Voices for Japanese, Hindi, Chinese, Spanish, French, Italian and Portuguese are in the list. Orbit ships an English phonemizer only, so those voices read Latin-script text with English rules and sound rough. They are marked experimental. Japanese, Chinese, Korean and Hindi scripts are not read yet.";

export type VoiceGroup = { readonly label: string; readonly voices: readonly TtsVoice[] };

/** English first (US, then UK), then the other languages by name. Voices sort by name. */
export function groupVoicesByLanguage(voices: readonly TtsVoice[]): readonly VoiceGroup[] {
  const groups = new Map<string, TtsVoice[]>();
  for (const voice of voices) groups.set(voice.languageLabel, [...(groups.get(voice.languageLabel) ?? []), voice]);
  const rank = (label: string) => (label === "English (US)" ? 0 : label === "English (UK)" ? 1 : 2);
  return [...groups.entries()]
    .toSorted(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([label, items]) => ({
      label,
      voices: items.toSorted((a, b) => a.name.localeCompare(b.name)),
    }));
}

export const formatMegabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

export function downloadPercent(status: Pick<TtsStatus, "downloaded" | "size">): number {
  if (status.size <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((status.downloaded / status.size) * 100)));
}

export type ReadAloudModelState = "installed" | "downloading" | "verifying" | "failed" | "missing";

export function modelState(status: Pick<TtsStatus, "installed" | "state">): ReadAloudModelState {
  if (status.state === "downloading") return "downloading";
  if (status.state === "verifying") return "verifying";
  if (status.state === "failed") return "failed";
  return status.installed ? "installed" : "missing";
}
