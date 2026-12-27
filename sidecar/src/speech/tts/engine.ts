import type { TtsVoice } from "@orbit/contracts";

/** One piece of speech: 16-bit little-endian mono PCM. */
export type SpeechChunk = {
  readonly pcm: Int16Array;
  readonly sampleRate: number;
  readonly sentenceIndex: number;
  readonly sentenceCount: number;
};

export type SpeechOutEngineStatus = {
  readonly id: string;
  readonly name: string;
  /** True when the model files are present and verified. */
  readonly installed: boolean;
  /** True while a worker holds the model in memory. */
  readonly loaded: boolean;
};

/** A speech-out engine. Kokoro is the first. Others (for example Woof) plug in behind this. */
export interface SpeechOutEngine {
  /** Yields audio sentence by sentence. Stops when `signal` aborts. Text is already clean. */
  synthesize(
    text: string,
    voice: string,
    speed: number,
    signal: AbortSignal,
  ): AsyncIterable<SpeechChunk>;
  voices(): readonly TtsVoice[];
  status(): Promise<SpeechOutEngineStatus>;
  /** Releases the model and any child process. */
  dispose(): Promise<void>;
}
