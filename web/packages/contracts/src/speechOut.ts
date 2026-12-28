// Text-to-speech ("speech out"). Status and download use the voice HTTP group; audio streams over
// a WebSocket: JSON text frames carry events, binary frames carry 16-bit little-endian mono PCM.
import * as Schema from "effect/Schema";

export const TTS_STREAM_PATH = "/ws/tts";
export const TTS_SAMPLE_RATE = 24_000;
export const TTS_MAX_TEXT_CHARS = 20_000;
export const TTS_MIN_SPEED = 0.5;
export const TTS_MAX_SPEED = 2;
export const TTS_DEFAULT_SPEED = 1;
export const TTS_DEFAULT_VOICE = "af_heart";
export const TTS_ENGINES = ["kokoro"] as const;
export const TTS_DEFAULT_ENGINE = "kokoro";

export const TtsEngineId = Schema.Literals(TTS_ENGINES);
export type TtsEngineId = typeof TtsEngineId.Type;

/** Kokoro ids are `<language letter><gender letter>_<name>`, for example `af_heart`. */
export const TtsVoiceId = Schema.String.check(
  Schema.isMaxLength(40),
  Schema.isPattern(/^[a-z]{2}_[a-z0-9]+$/),
);
export type TtsVoiceId = typeof TtsVoiceId.Type;

export const TtsSpeed = Schema.Finite.check(
  Schema.isBetween({ minimum: TTS_MIN_SPEED, maximum: TTS_MAX_SPEED }),
);

export const TtsVoice = Schema.Struct({
  id: TtsVoiceId,
  name: Schema.String,
  /** BCP 47 tag, for example `en-US`. */
  language: Schema.String,
  languageLabel: Schema.String,
  gender: Schema.Literals(["female", "male"]),
  /** Voices that need a phonemizer Orbit does not ship may sound rough. */
  experimental: Schema.Boolean,
});
export type TtsVoice = typeof TtsVoice.Type;

export const TtsDownloadState = Schema.Literals(["idle", "downloading", "verifying", "failed"]);
export type TtsDownloadState = typeof TtsDownloadState.Type;

export const TtsStatus = Schema.Struct({
  engine: TtsEngineId,
  engineName: Schema.String,
  installed: Schema.Boolean,
  /** Bytes of the whole voice pack. */
  size: Schema.Finite,
  license: Schema.String,
  revision: Schema.String,
  sourceUrl: Schema.String,
  state: TtsDownloadState,
  downloaded: Schema.Finite,
  error: Schema.optionalKey(Schema.String),
  voices: Schema.Array(TtsVoice),
});
export type TtsStatus = typeof TtsStatus.Type;

export const TtsDownloadRequest = Schema.Struct({ engine: TtsEngineId });

export const TtsStreamCommand = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("speak"),
    /** Echoed by every event for this request. */
    id: Schema.Int,
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(TTS_MAX_TEXT_CHARS)),
    voice: TtsVoiceId,
    speed: TtsSpeed,
    /** `replace` (default) stops what is playing. `append` waits for it. */
    mode: Schema.optionalKey(Schema.Literals(["replace", "append"])),
  }),
  Schema.Struct({ type: Schema.Literal("stop") }),
]);
export type TtsStreamCommand = typeof TtsStreamCommand.Type;

export const TtsStreamEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("start"), id: Schema.Int, sampleRate: Schema.Int }),
  Schema.Struct({
    type: Schema.Literal("sentence"),
    id: Schema.Int,
    index: Schema.Int,
    count: Schema.Int,
  }),
  Schema.Struct({ type: Schema.Literal("done"), id: Schema.Int }),
  Schema.Struct({ type: Schema.Literal("stopped"), id: Schema.optionalKey(Schema.Int) }),
  Schema.Struct({
    type: Schema.Literal("error"),
    id: Schema.optionalKey(Schema.Int),
    message: Schema.String,
  }),
]);
export type TtsStreamEvent = typeof TtsStreamEvent.Type;
