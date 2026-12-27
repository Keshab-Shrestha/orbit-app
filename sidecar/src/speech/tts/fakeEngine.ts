import type { TtsVoice } from "@orbit/contracts";

import type { SpeechChunk, SpeechOutEngine } from "./engine.ts";
import { splitSentences } from "./text.ts";
import { VOICES } from "./voices.ts";

/** Test engine: one short chunk per sentence. `gate` lets a test pause between sentences. */
export class FakeEngine implements SpeechOutEngine {
  readonly calls: Array<{ text: string; voice: string; speed: number }> = [];
  gate: Promise<void> = Promise.resolve();
  failWith: string | undefined;
  disposed = false;

  voices(): readonly TtsVoice[] {
    return VOICES;
  }

  async status() {
    return { id: "fake", name: "Fake", installed: true, loaded: true };
  }

  async *synthesize(text: string, voice: string, speed: number, signal: AbortSignal) {
    this.calls.push({ text, voice, speed });
    const sentences = splitSentences(text);
    for (const [index, _sentence] of sentences.entries()) {
      await this.gate;
      if (signal.aborted) return;
      if (this.failWith) throw new Error(this.failWith);
      const chunk: SpeechChunk = {
        pcm: Int16Array.from([index, index, index]),
        sampleRate: 24_000,
        sentenceIndex: index,
        sentenceCount: sentences.length,
      };
      yield chunk;
    }
  }

  async dispose() {
    this.disposed = true;
  }
}
