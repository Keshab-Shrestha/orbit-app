// One speaker at a time. A new request stops what is playing ("stop on new input") unless it
// asks to wait. Engine-agnostic: it cleans and checks text, then drives any SpeechOutEngine.
import { TTS_MAX_TEXT_CHARS } from "@orbit/contracts";

import type { SpeechChunk, SpeechOutEngine } from "./engine.ts";
import { cleanTextForSpeech } from "./text.ts";
import { TtsRequestError, validateVoiceAndSpeed } from "./voices.ts";

export type SpeakRequest = {
  readonly text: string;
  readonly voice: string;
  readonly speed: number;
  /** `replace` (default) stops everything else first. `append` waits its turn. */
  readonly mode?: "replace" | "append";
};

export type SpeakEvent =
  | { readonly type: "start" }
  | { readonly type: "chunk"; readonly chunk: SpeechChunk }
  | { readonly type: "done" }
  | { readonly type: "stopped" }
  | { readonly type: "error"; readonly message: string };

type Job = {
  readonly text: string;
  readonly request: SpeakRequest;
  readonly onEvent: (event: SpeakEvent) => void;
  readonly controller: AbortController;
};

export type SpeakHandle = { readonly stop: () => void };

export class SpeechOutQueue {
  private readonly waiting: Job[] = [];
  private active: Job | undefined;

  private readonly engine: SpeechOutEngine;

  constructor(engine: SpeechOutEngine) {
    this.engine = engine;
  }

  /** Throws TtsRequestError before anything starts if the request is not valid. */
  speak(request: SpeakRequest, onEvent: (event: SpeakEvent) => void): SpeakHandle {
    if (request.text.length > TTS_MAX_TEXT_CHARS)
      throw new TtsRequestError(`Text is longer than ${TTS_MAX_TEXT_CHARS} characters.`);
    validateVoiceAndSpeed(request.voice, request.speed);
    const text = cleanTextForSpeech(request.text);
    if (!text) throw new TtsRequestError("There is nothing to read aloud.");
    if ((request.mode ?? "replace") === "replace") this.stop();
    const job: Job = { text, request, onEvent, controller: new AbortController() };
    this.waiting.push(job);
    void this.pump();
    return { stop: () => this.cancel(job) };
  }

  /** Stops the active request and drops the waiting ones. */
  stop(): void {
    for (const job of this.waiting.splice(0)) job.onEvent({ type: "stopped" });
    this.active?.controller.abort();
  }

  get isBusy(): boolean {
    return this.active !== undefined || this.waiting.length > 0;
  }

  private cancel(job: Job) {
    const at = this.waiting.indexOf(job);
    if (at >= 0) {
      this.waiting.splice(at, 1);
      job.onEvent({ type: "stopped" });
    } else if (this.active === job) job.controller.abort();
  }

  private async pump(): Promise<void> {
    if (this.active) return;
    const job = this.waiting.shift();
    if (!job) return;
    this.active = job;
    try {
      job.onEvent({ type: "start" });
      for await (const chunk of this.engine.synthesize(
        job.text,
        job.request.voice,
        job.request.speed,
        job.controller.signal,
      )) {
        if (job.controller.signal.aborted) break;
        job.onEvent({ type: "chunk", chunk });
      }
      job.onEvent({ type: job.controller.signal.aborted ? "stopped" : "done" });
    } catch (error) {
      job.onEvent(
        job.controller.signal.aborted
          ? { type: "stopped" }
          : { type: "error", message: error instanceof Error ? error.message : String(error) },
      );
    } finally {
      this.active = undefined;
      void this.pump();
    }
  }
}
