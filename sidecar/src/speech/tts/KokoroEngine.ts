// @effect-diagnostics nodeBuiltinImport:off - forks a child process; plain Node.
// @effect-diagnostics globalTimers:off - plain Node class with timeouts; no Effect runtime here.
// @effect-diagnostics extendsNativeError:off - thrown inside promise code, never an Effect failure.
// Kokoro speech engine. The model runs in a forked child (see kokoro-worker.ts). The host never
// loads the ONNX runtime, so killing the child (abort, idle, shutdown, crash) cannot hurt the host.
import { fork, type ChildProcess } from "node:child_process";
import * as NodeFs from "node:fs";
import { fileURLToPath } from "node:url";

import type { TtsVoice } from "@orbit/contracts";

import type { SpeechChunk, SpeechOutEngine, SpeechOutEngineStatus } from "./engine.ts";
import type { WorkerReply, WorkerRequest } from "./kokoro-worker.ts";
import { splitSentences } from "./text.ts";
import type { TtsModelStore } from "./TtsModelStore.ts";
import { VOICES, validateSpeakableScript, validateVoiceAndSpeed } from "./voices.ts";

export const KOKORO_ENGINE_ID = "kokoro";
const LOAD_TIMEOUT_MS = 60_000;
const SENTENCE_TIMEOUT_MS = 60_000;
const IDLE_UNLOAD_MS = 5 * 60_000;

export class KokoroError extends Error {
  override readonly name = "KokoroError";
}

/** The built bundle has `kokoro-worker.mjs` beside the chunk. Source runs the `.ts` file. */
function workerPath(): string {
  const built = fileURLToPath(new URL("./kokoro-worker.mjs", import.meta.url));
  return NodeFs.existsSync(built) ? built : fileURLToPath(new URL("./kokoro-worker.ts", import.meta.url));
}

type Pending = {
  readonly resolve: (reply: Extract<WorkerReply, { type: "audio" }>) => void;
  readonly reject: (error: Error) => void;
};

export type KokoroEngineOptions = {
  readonly store: TtsModelStore;
  /** Replaced in tests. */
  readonly workerFile?: string;
  readonly idleUnloadMs?: number;
};

export class KokoroEngine implements SpeechOutEngine {
  private child: ChildProcess | undefined;
  private starting: Promise<ChildProcess> | undefined;
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;

  private readonly options: KokoroEngineOptions;

  constructor(options: KokoroEngineOptions) {
    this.options = options;
  }

  voices(): readonly TtsVoice[] {
    return VOICES;
  }

  async status(): Promise<SpeechOutEngineStatus> {
    return {
      id: KOKORO_ENGINE_ID,
      name: "Kokoro",
      installed: await this.options.store.isReady(),
      loaded: this.child !== undefined,
    };
  }

  async *synthesize(
    text: string,
    voice: string,
    speed: number,
    signal: AbortSignal,
  ): AsyncIterable<SpeechChunk> {
    validateVoiceAndSpeed(voice, speed);
    validateSpeakableScript(text);
    const sentences = splitSentences(text);
    for (const [index, sentence] of sentences.entries()) {
      if (signal.aborted) return;
      const reply = await this.request(sentence, voice, speed, signal);
      if (!reply) return;
      yield {
        pcm: reply.pcm,
        sampleRate: reply.sampleRate,
        sentenceIndex: index,
        sentenceCount: sentences.length,
      };
    }
  }

  /** Resolves undefined when `signal` aborts first; the worker finishes the sentence and its result is dropped. */
  private async request(text: string, voice: string, speed: number, signal: AbortSignal) {
    const child = await this.ensureWorker();
    if (signal.aborted) return undefined;
    clearTimeout(this.idleTimer);
    const id = this.nextId++;
    const request: WorkerRequest = { type: "synthesize", id, text, voice, speed };
    return await new Promise<Extract<WorkerReply, { type: "audio" }> | undefined>(
      (resolve, reject) => {
        const timer = setTimeout(() => {
          this.kill(new KokoroError("Speech synthesis timed out."));
        }, SENTENCE_TIMEOUT_MS);
        const finish = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          this.pending.delete(id);
          this.scheduleIdleUnload();
        };
        const onAbort = () => {
          finish();
          resolve(undefined);
        };
        this.pending.set(id, {
          resolve: (reply) => {
            finish();
            resolve(reply);
          },
          reject: (error) => {
            finish();
            reject(error);
          },
        });
        signal.addEventListener("abort", onAbort, { once: true });
        child.send(request, (error) => {
          if (error) this.pending.get(id)?.reject(new KokoroError("The voice worker is gone."));
        });
      },
    );
  }

  private ensureWorker(): Promise<ChildProcess> {
    if (this.child) return Promise.resolve(this.child);
    this.starting ??= this.start().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async start(): Promise<ChildProcess> {
    const directory = await this.options.store.verifiedDirectory();
    if (!directory) throw new KokoroError("The Kokoro voice pack is not installed.");
    const file = this.options.workerFile ?? workerPath();
    const child = fork(file, [], {
      serialization: "advanced",
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      execArgv: file.endsWith(".ts") ? ["--experimental-strip-types"] : [],
    });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    // A send to a dead worker is an 'error' event; the exit handler fails the waiting requests.
    child.on("error", () => {});
    child.on("exit", (code, signal) => {
      if (this.child === child) this.child = undefined;
      const detail = stderr.trim().split("\n").filter(Boolean).pop();
      const error = new KokoroError(
        `Kokoro stopped (${signal ?? `exit code ${code}`})${detail ? `: ${detail}` : ""}`,
      );
      for (const pending of [...this.pending.values()]) pending.reject(error);
    });
    child.on("message", (reply: WorkerReply) => {
      if (reply.type === "audio") this.pending.get(reply.id)?.resolve(reply);
      else if (reply.type === "error")
        this.pending.get(reply.id)?.reject(new KokoroError(reply.message));
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new KokoroError("Kokoro took too long to load."));
      }, LOAD_TIMEOUT_MS);
      const onMessage = (reply: WorkerReply) => {
        if (reply.type === "ready") {
          clearTimeout(timer);
          resolve();
        } else if (reply.type === "load-error") {
          clearTimeout(timer);
          child.kill("SIGKILL");
          reject(new KokoroError(`Could not load Kokoro: ${reply.message}`));
        }
      };
      child.on("message", onMessage);
      child.once("exit", () => {
        clearTimeout(timer);
        reject(new KokoroError("Kokoro stopped while loading."));
      });
      child.send({ type: "init", directory });
    });
    this.child = child;
    this.scheduleIdleUnload();
    return child;
  }

  private scheduleIdleUnload() {
    clearTimeout(this.idleTimer);
    if (this.pending.size > 0) return;
    this.idleTimer = setTimeout(() => {
      this.kill(new KokoroError("Idle unload."));
    }, this.options.idleUnloadMs ?? IDLE_UNLOAD_MS);
    this.idleTimer.unref();
  }

  private kill(reason: Error) {
    clearTimeout(this.idleTimer);
    const child = this.child;
    this.child = undefined;
    for (const pending of [...this.pending.values()]) pending.reject(reason);
    // SIGKILL is safe at any time: the worker is a separate process.
    child?.kill("SIGKILL");
  }

  async dispose(): Promise<void> {
    this.kill(new KokoroError("Kokoro was shut down."));
  }
}
