// @effect-diagnostics extendsNativeError:off - thrown from plain code, never an Effect failure.
import { TTS_DEFAULT_VOICE, TTS_MAX_SPEED, TTS_MIN_SPEED, type TtsVoice } from "@orbit/contracts";

import manifest from "./kokoro-manifest.json" with { type: "json" };

type LanguageInfo = {
  readonly tag: string;
  readonly label: string;
  /** The English phonemizer is the only one Orbit ships, so other languages sound rough. */
  readonly experimental: boolean;
};

/** The first letter of a Kokoro voice id names its language. */
export const LANGUAGES: Readonly<Record<string, LanguageInfo>> = {
  a: { tag: "en-US", label: "English (US)", experimental: false },
  b: { tag: "en-GB", label: "English (UK)", experimental: false },
  e: { tag: "es", label: "Spanish", experimental: true },
  f: { tag: "fr-FR", label: "French", experimental: true },
  h: { tag: "hi", label: "Hindi", experimental: true },
  i: { tag: "it", label: "Italian", experimental: true },
  j: { tag: "ja", label: "Japanese", experimental: true },
  p: { tag: "pt-BR", label: "Portuguese (Brazil)", experimental: true },
  z: { tag: "zh", label: "Chinese (Mandarin)", experimental: true },
};

const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

function describe(id: string): TtsVoice | undefined {
  const language = LANGUAGES[id.charAt(0)];
  const gender = id.charAt(1) === "f" ? "female" : id.charAt(1) === "m" ? "male" : undefined;
  if (!language || !gender || id.charAt(2) !== "_") return undefined;
  return {
    id,
    name: capitalize(id.slice(3)),
    language: language.tag,
    languageLabel: language.label,
    gender,
    experimental: language.experimental,
  };
}

/** Every named voice file in the pinned manifest. The list is fixed, so it is the allow list. The bare `af` file is a legacy default and is left out. */
export const VOICES: readonly TtsVoice[] = manifest.files
  .filter((file) => file.file.startsWith("voices/") && file.file.endsWith(".bin"))
  .map((file) => describe(file.file.slice("voices/".length, -".bin".length)))
  .filter((voice): voice is TtsVoice => voice !== undefined);

const KNOWN_VOICES = new Set(VOICES.map((voice) => voice.id));

export const isKnownVoice = (voice: string) => KNOWN_VOICES.has(voice);
export const voiceLanguage = (voice: string): LanguageInfo | undefined =>
  isKnownVoice(voice) ? LANGUAGES[voice.charAt(0)] : undefined;

export class TtsRequestError extends Error {
  override readonly name = "TtsRequestError";
}

/** Throws TtsRequestError for a voice or speed the engine cannot use. */
export function validateVoiceAndSpeed(voice: string, speed: number): void {
  if (!isKnownVoice(voice)) throw new TtsRequestError(`Unknown voice "${voice}".`);
  if (!Number.isFinite(speed) || speed < TTS_MIN_SPEED || speed > TTS_MAX_SPEED)
    throw new TtsRequestError(`Speed must be between ${TTS_MIN_SPEED} and ${TTS_MAX_SPEED}.`);
}

export const DEFAULT_VOICE = TTS_DEFAULT_VOICE;

/** Scripts that need a phonemizer Orbit does not ship. The English one turns them into noise. */
const UNSUPPORTED_SCRIPTS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Devanagari}\p{Script=Hangul}]/u;

/** Throws TtsRequestError for text the shipped phonemizer cannot read. */
export function validateSpeakableScript(text: string): void {
  if (UNSUPPORTED_SCRIPTS.test(text))
    throw new TtsRequestError(
      "Japanese, Chinese, Korean and Hindi text needs a phonemizer that Orbit does not ship yet.",
    );
}
