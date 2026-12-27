// Plays read-aloud audio. One player speaks at a time. Audio arrives as 16-bit PCM over a
// WebSocket and is scheduled back to back with Web Audio. Everything outside the browser
// (socket, audio context, URL lookup) is injected so tests can use fakes.
import { TtsStreamEvent } from "@orbit/contracts";
import * as Schema from "effect/Schema";

export type SpeechOutPhase = "idle" | "loading" | "playing";
export type SpeechOutSnapshot = {
  readonly paused?: boolean;
  readonly phase: SpeechOutPhase;
  /** Identifies what is being read, for example a message id. */
  readonly key: string | null;
  /** 0 to 1, smoothed loudness for the UI. */
  readonly level: number;
  readonly error: string | null;
};

export type SpeakInput = {
  readonly key: string;
  readonly text: string;
  readonly voice: string;
  readonly speed: number;
  readonly url: () => Promise<string>;
};

type SocketLike = {
  binaryType: string;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  onopen: (() => void) | null;
  send(data: string): void;
  close(): void;
};

type SourceLike = {
  buffer: unknown;
  onended: (() => void) | null;
  connect(node: unknown): void;
  start(when: number): void;
  stop(): void;
};

export type AudioLike = {
  readonly currentTime: number;
  readonly destination: unknown;
  suspend?(): Promise<void>;
  resume(): Promise<void>;
  close(): Promise<void>;
  createBuffer(
    channels: number,
    length: number,
    sampleRate: number,
  ): { copyToChannel(data: Float32Array, channel: number): void; duration: number };
  createBufferSource(): SourceLike;
  createAnalyser(): {
    fftSize: number;
    connect(node: unknown): void;
    getFloatTimeDomainData(into: Float32Array<ArrayBuffer>): void;
  };
};

export type SpeechOutDeps = {
  readonly createSocket: (url: string) => SocketLike;
  readonly createAudio: () => AudioLike;
  readonly schedule?: (callback: () => void) => number;
  readonly cancelSchedule?: (handle: number) => void;
};

const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(TtsStreamEvent));
const INITIAL: SpeechOutSnapshot = { phase: "idle", key: null, level: 0, error: null };
const START_DELAY_SECONDS = 0.05;

export function pcm16ToFloat32(bytes: ArrayBuffer | Uint8Array): Float32Array {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const samples = new Int16Array(view.byteLength >> 1);
  new Uint8Array(samples.buffer).set(view.subarray(0, samples.length * 2));
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i]! / 32768;
  return out;
}

export class SpeechOutPlayer {
  private snapshot: SpeechOutSnapshot = INITIAL;
  private controls = INITIAL;
  private readonly listeners = new Set<() => void>();
  private readonly deps: SpeechOutDeps;
  private socket: SocketLike | undefined;
  private audio: AudioLike | undefined;
  private analyser: ReturnType<AudioLike["createAnalyser"]> | undefined;
  private sources = new Set<SourceLike>();
  private nextStart = 0;
  private generation = 0;
  private serverDone = false;
  private levelHandle: number | undefined;
  private sampleRate = 24_000;
  private release: (() => void) | undefined;

  constructor(deps: SpeechOutDeps) {
    this.deps = deps;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  getSnapshot = () => this.snapshot;

  getControls = () => this.controls;

  setPaused = async (paused: boolean) => {
    const audio = this.audio;
    if (!audio?.suspend || this.snapshot.phase !== "playing" || !!this.snapshot.paused === paused) return;
    const generation = this.generation;
    try {
      await (paused ? audio.suspend() : audio.resume());
      if (generation !== this.generation || this.snapshot.phase !== "playing") return;
      this.set({ paused, level: 0 });
      if (!paused && this.levelHandle === undefined) this.pollLevel(generation);
    } catch {
      if (generation === this.generation) throw new Error("Could not change playback. Try reading again.");
    }
  };

  private set(patch: Partial<SpeechOutSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    if (patch.phase !== undefined || patch.paused !== undefined || patch.error !== undefined || patch.key !== undefined)
      this.controls = this.snapshot;
    for (const listener of this.listeners) listener();
  }

  /** Stops anything playing, then starts reading `input.text`. Resolves when the audio has ended. */
  async speak(input: SpeakInput): Promise<void> {
    this.stop();
    const generation = ++this.generation;
    this.set({ phase: "loading", key: input.key, level: 0, error: null });
    const audio = (this.audio ??= this.deps.createAudio());
    this.analyser = audio.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.connect(audio.destination);
    this.nextStart = 0;
    this.serverDone = false;
    try {
      await audio.resume();
      const url = await input.url();
      if (generation !== this.generation) return;
      await new Promise<void>((resolve, reject) => {
        this.release = resolve;
        const socket = this.deps.createSocket(url);
        this.socket = socket;
        socket.binaryType = "arraybuffer";
        const fail = (message: string) => {
          this.closeSocket();
          reject(new Error(message));
        };
        socket.onopen = () =>
          socket.send(
            JSON.stringify({ type: "speak", id: generation, text: input.text, voice: input.voice, speed: input.speed }),
          );
        socket.onerror = () => fail("Could not reach the voice service.");
        socket.onclose = () => fail("The voice service closed the connection.");
        socket.onmessage = ({ data }) => {
          if (generation !== this.generation) return;
          if (typeof data !== "string") return this.enqueue(audio, data as ArrayBuffer, generation);
          const event = decodeEvent(data);
          if (event.type === "start") this.sampleRate = event.sampleRate;
          else if (event.type === "error") fail(event.message);
          else if (event.type === "done" || event.type === "stopped") {
            // The server has sent everything. The sound may still be playing; the last
            // source's onended returns the player to idle.
            this.serverDone = true;
            this.closeSocket();
            if (this.sources.size === 0) this.reset();
            resolve();
          }
        };
      });
    } catch (error) {
      if (generation === this.generation) {
        this.reset();
        this.set({ error: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  private enqueue(audio: AudioLike, bytes: ArrayBuffer, generation: number) {
    const samples = pcm16ToFloat32(bytes);
    if (samples.length === 0) return;
    const buffer = audio.createBuffer(1, samples.length, this.sampleRate);
    buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyser);
    const when = Math.max(audio.currentTime + START_DELAY_SECONDS, this.nextStart);
    this.nextStart = when + buffer.duration;
    this.sources.add(source);
    source.onended = () => {
      this.sources.delete(source);
      if (generation === this.generation && this.sources.size === 0 && this.serverDone) this.reset();
    };
    source.start(when);
    if (this.snapshot.phase !== "playing") {
      this.set({ phase: "playing" });
      this.pollLevel(generation);
    }
  }

  private pollLevel(generation: number) {
    const schedule = this.deps.schedule ?? ((callback) => requestAnimationFrame(callback));
    const data = new Float32Array(512);
    const tick = () => {
      if (generation !== this.generation || !this.analyser) return;
      if (this.snapshot.paused || this.snapshot.phase !== "playing") {
        this.levelHandle = undefined;
        return;
      }
      this.analyser.getFloatTimeDomainData(data);
      let sum = 0;
      for (const value of data) sum += value * value;
      const rms = Math.sqrt(sum / data.length);
      const level = Math.min(1, rms * 4);
      this.set({ level: Math.max(level, this.snapshot.level * 0.8) });
      this.levelHandle = schedule(tick);
    };
    this.levelHandle = schedule(tick);
  }

  private closeSocket() {
    const socket = this.socket;
    this.socket = undefined;
    if (!socket) return;
    socket.onmessage = socket.onclose = socket.onerror = socket.onopen = null;
    socket.close();
  }

  private reset() {
    this.closeSocket();
    for (const source of this.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // A source that never started cannot be stopped.
      }
    }
    this.sources.clear();
    if (this.levelHandle !== undefined)
      (this.deps.cancelSchedule ?? ((handle) => cancelAnimationFrame(handle)))(this.levelHandle);
    this.levelHandle = undefined;
    this.analyser = undefined;
    this.release = undefined;
    this.set({ phase: "idle", key: null, level: 0, paused: false });
  }

  /** Stops the sound and tells the server to stop synthesizing. */
  stop() {
    if (this.snapshot.phase === "idle" && !this.socket) return;
    this.generation++;
    this.release?.();
    try {
      this.socket?.send(JSON.stringify({ type: "stop" }));
    } catch {
      // The socket is already closed.
    }
    this.reset();
  }

  dispose() {
    this.stop();
    void this.audio?.close();
    this.audio = undefined;
  }
}
