// Status, download job and speaking for the speech-out feature, without any Effect plumbing.
import type { TtsDownloadState, TtsStatus } from "@orbit/contracts";

import type { SpeechOutEngine } from "./engine.ts";
import { type SpeakEvent, type SpeakHandle, type SpeakRequest, SpeechOutQueue } from "./SpeechOutQueue.ts";
import {
  KOKORO_TOTAL_BYTES,
  type TtsModelStore,
  TtsDownloadError,
} from "./TtsModelStore.ts";

export type SpeechOutControllerOptions = {
  readonly engine: SpeechOutEngine;
  readonly store: TtsModelStore;
  readonly engineName?: string;
};

export class SpeechOutController {
  private readonly queue: SpeechOutQueue;
  private state: TtsDownloadState = "idle";
  private downloaded = 0;
  private error: string | undefined;
  private download: AbortController | undefined;

  private readonly options: SpeechOutControllerOptions;

  constructor(options: SpeechOutControllerOptions) {
    this.options = options;
    this.queue = new SpeechOutQueue(options.engine);
  }

  async status(): Promise<TtsStatus> {
    const installed = await this.options.store.isReady();
    const { model, revision, license } = this.options.store.manifest;
    return {
      engine: "kokoro",
      engineName: this.options.engineName ?? "Kokoro",
      installed,
      size: KOKORO_TOTAL_BYTES,
      license,
      revision,
      sourceUrl: `https://huggingface.co/${model}`,
      state: this.state,
      downloaded: installed && this.state === "idle" ? KOKORO_TOTAL_BYTES : this.downloaded,
      ...(this.error === undefined ? {} : { error: this.error }),
      voices: this.options.engine.voices(),
    };
  }

  /** Starts the download if none runs. Returns at once; poll `status` for progress. */
  async startDownload(): Promise<TtsStatus> {
    if (!this.download) {
      const controller = new AbortController();
      this.download = controller;
      this.state = "downloading";
      this.downloaded = 0;
      this.error = undefined;
      void this.options.store
        .download({
          signal: controller.signal,
          onProgress: (bytes) => {
            this.downloaded = bytes;
            this.state = "downloading";
          },
          onVerifying: () => {
            this.state = "verifying";
          },
        })
        .then(() => {
          this.state = "idle";
        })
        .catch((cause: unknown) => {
          const cancelled = cause instanceof TtsDownloadError && cause.reason === "cancelled";
          this.state = cancelled ? "idle" : "failed";
          this.error = cancelled ? undefined : cause instanceof Error ? cause.message : String(cause);
        })
        .finally(() => {
          this.download = undefined;
        });
    }
    return await this.status();
  }

  async cancelDownload(): Promise<TtsStatus> {
    this.download?.abort();
    return await this.status();
  }

  speak(request: SpeakRequest, onEvent: (event: SpeakEvent) => void): SpeakHandle {
    return this.queue.speak(request, onEvent);
  }

  stop(): void {
    this.queue.stop();
  }

  async dispose(): Promise<void> {
    this.download?.abort();
    this.queue.stop();
    await this.options.engine.dispose();
  }
}

