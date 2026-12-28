// Client of the native bridge: one WebSocket on the same origin, `/__orbit/native`.
// Without the Orbit app the route is missing (404) or says native:false. Then the web app
// keeps working with in-window controls, and this client stays quiet.
import * as Schema from "effect/Schema";

export type HoldId = "dictate" | "talk";
export type HoldPhase = "down" | "up" | "cancel";
export type InsertMethod = "accessibility" | "paste" | "clipboard";

export interface NativePermissions {
  readonly inputMonitoring: boolean;
  readonly accessibility: boolean;
  /** True when the helper can stop the keys of an active chord from typing (Accessibility granted). */
  readonly swallow?: boolean | undefined;
}

/** How a chord capture reads keys (ADR-041). `auto` decides between a hold and a tap sequence. */
export type CaptureMode = "auto" | "hold" | "tap";

export interface InsertResult {
  readonly ok: boolean;
  readonly method: InsertMethod | null;
  readonly reason: string | null;
}

const Frame = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("status"),
    native: Schema.Boolean,
    swallow: Schema.optional(Schema.Boolean),
    permissions: Schema.optional(
      Schema.Struct({ inputMonitoring: Schema.Boolean, accessibility: Schema.Boolean, swallow: Schema.optional(Schema.Boolean) }),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("hold"),
    id: Schema.Literals(["dictate", "talk"]),
    phase: Schema.Literals(["down", "up", "cancel"]),
  }),
  Schema.Struct({
    type: Schema.Literal("inserted"),
    id: Schema.String,
    ok: Schema.Boolean,
    method: Schema.optional(Schema.NullOr(Schema.Literals(["accessibility", "paste", "clipboard"]))),
    reason: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({ type: Schema.Literal("captureReady") }),
  Schema.Struct({ type: Schema.Literal("capturePressed"), keys: Schema.Array(Schema.String) }),
  Schema.Struct({ type: Schema.Literal("captureTap"), count: Schema.Number, token: Schema.String }),
  Schema.Struct({ type: Schema.Literal("captured"), chord: Schema.String }),
  Schema.Struct({ type: Schema.Literal("captureCancelled") }),
  Schema.Struct({ type: Schema.Literal("error"), code: Schema.String, message: Schema.optional(Schema.String) }),
]);
const decodeFrame = Schema.decodeUnknownSync(Frame);

/**
 * How a native chord capture ended. `timeout` is the 15 s limit (never silent). `error` carries the helper or bridge
 * code: `input_monitoring_denied`, `native_absent`, `native_lost` (the helper went away), `bridge_closed`, `no_ready`
 * (the helper did not confirm it was listening).
 */
export type CaptureResult =
  | { readonly kind: "captured"; readonly chord: string }
  | { readonly kind: "cancelled" }
  /** The helper ended the capture on one tap (`capture_single_tap`). The page says so and starts again. */
  | { readonly kind: "refused"; readonly code: string }
  | { readonly kind: "timeout" }
  | { readonly kind: "error"; readonly code: string };

/**
 * Live parts of a capture. `onReady`: the helper hears keys now. `onPressed`: the keys held now (canonical order).
 * `onTap`: a tap completed (count 1 to 6) or the count started again (count 0). `onNotice`: a non-fatal helper notice.
 */
export interface CaptureHandlers {
  readonly onReady?: () => void;
  readonly onPressed?: (keys: readonly string[]) => void;
  readonly onTap?: (count: number, token: string) => void;
  readonly onNotice?: (code: "capture_too_many") => void;
}

/**
 * Where the link to the helper stands. `connecting`: no answer yet. `native`: the helper is attached.
 * `no-helper`: the app answered native:false. `offline`: the socket failed or closed (not signed in yet, a plain
 * browser tab, or the app stopped). The bridge keeps trying in every state but `native`.
 */
export type BridgeLink = "connecting" | "native" | "no-helper" | "offline";

export interface BridgeConfig {
  readonly dictate: string;
  readonly talk: string;
  readonly enabled: boolean;
}

export interface BridgeSnapshot {
  /** True once the app said native:true. */
  readonly native: boolean;
  readonly connected: boolean;
  /** Null until the native side reports. */
  readonly permissions: NativePermissions | null;
  /** Null until the helper says. False: the keys of a chord also type in other apps. */
  readonly swallow: boolean | null;
  readonly link: BridgeLink;
  /** Message of the last helper error (for people), or its code. Cleared when a capture starts. */
  readonly lastError: string | null;
  /** Code of the last helper error (`input_monitoring_denied`...). */
  readonly lastErrorCode: string | null;
}

export interface BridgeEvents {
  onHold(id: HoldId, phase: HoldPhase): void;
}

/** What the helper shows over the app in front while a dictation runs (fixed words, never the text). */
export type IndicatorPhase = "hidden" | "preparing" | "listening" | "transcribing" | "copied" | "unheard" | "failed";

/** The part of WebSocket the client uses. Tests pass a fake. */
export interface SocketLike {
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(): void;
}

export interface BridgeDeps {
  readonly createSocket: (url: string) => SocketLike;
  readonly setTimer: (fn: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly url: string;
  readonly randomId: () => string;
}

export const BRIDGE_PATH = "/__orbit/native";
/** Capped at 10 s. The bridge never gives up: the sign-in may come later, or the app may start later. */
const BACKOFF_MS = [500, 1000, 2000, 5000, 10_000] as const;
const INSERT_TIMEOUT_MS = 5000;
/** The helper ends a capture after 15 s. The page starts the same clock when it sends the command, so it speaks first. */
export const CAPTURE_TIMEOUT_MS = 15_000;
/** The helper must say `captureReady` within this time, or the helper is stuck. */
export const CAPTURE_READY_TIMEOUT_MS = 4000;

export function bridgeUrl(location: { protocol: string; host: string }): string {
  return `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${BRIDGE_PATH}`;
}

export class NativeBridge {
  private snapshot: BridgeSnapshot = {
    native: false,
    connected: false,
    permissions: null,
    swallow: null,
    link: "connecting",
    lastError: null,
    lastErrorCode: null,
  };
  private readonly listeners = new Set<() => void>();
  private socket: SocketLike | undefined;
  private config: BridgeConfig | undefined;
  private indicated: IndicatorPhase = "hidden";
  private retry = 0;
  private timer: unknown;
  private stopped = true;
  private capture:
    | {
        resolve: (r: CaptureResult) => void;
        timer: unknown;
        readyTimer: unknown;
        handlers: CaptureHandlers;
        /** Set by `capture_single_tap`: the helper ends the capture next, with `captureCancelled`. */
        refusal?: string;
      }
    | undefined;
  private readonly holdListeners = new Set<(id: HoldId, phase: HoldPhase) => void>();
  private readonly inserts = new Map<string, { resolve: (r: InsertResult) => void; timer: unknown }>();

  constructor(
    private readonly deps: BridgeDeps,
    private readonly events: BridgeEvents,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  getSnapshot = () => this.snapshot;

  private set(patch: Partial<BridgeSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    this.deps.clearTimer(this.timer);
    const socket = this.socket;
    this.socket = undefined;
    if (socket) {
      socket.onclose = socket.onerror = socket.onmessage = socket.onopen = null;
      socket.close();
    }
    for (const [id, pending] of this.inserts) {
      this.deps.clearTimer(pending.timer);
      pending.resolve({ ok: false, method: null, reason: "bridge_closed" });
      this.inserts.delete(id);
    }
    this.endCapture({ kind: "error", code: "bridge_closed" });
    this.set({ connected: false, native: false, swallow: null, link: "connecting" });
  }

  /** Connects now, with no wait (the sign-in session now exists, or the person asked). A live socket stays. */
  reconnectNow() {
    if (this.stopped || this.socket) return;
    this.deps.clearTimer(this.timer);
    this.retry = 0;
    this.connect();
  }

  private connect() {
    if (this.stopped) return;
    let socket: SocketLike;
    try {
      socket = this.deps.createSocket(this.deps.url);
    } catch {
      return this.scheduleRetry();
    }
    this.socket = socket;
    socket.onopen = () => {
      this.retry = 0;
      this.set({ connected: true });
      this.indicated = "hidden"; // the configure below clears the helper's indicator
      if (this.config) this.sendConfig(this.config);
      this.sendRaw({ type: "permissions" });
    };
    socket.onmessage = ({ data }) => this.receive(data);
    socket.onerror = () => undefined; // onclose follows
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.endCapture({ kind: "error", code: "bridge_closed" });
      const wasConnected = this.snapshot.connected;
      this.set({
        connected: false,
        native: false,
        swallow: null,
        link: "offline",
        permissions: wasConnected ? this.snapshot.permissions : null,
      });
      this.scheduleRetry();
    };
  }

  private scheduleRetry() {
    if (this.stopped) return;
    const delay = BACKOFF_MS[Math.min(this.retry, BACKOFF_MS.length - 1)]!;
    this.retry += 1;
    this.timer = this.deps.setTimer(() => this.connect(), delay);
  }

  private receive(data: unknown) {
    if (typeof data !== "string") return;
    let frame: Schema.Schema.Type<typeof Frame>;
    try {
      frame = decodeFrame(JSON.parse(data));
    } catch {
      return; // Unknown or broken frame: ignore.
    }
    switch (frame.type) {
      case "status":
        this.set({
          native: frame.native,
          link: frame.native ? "native" : "no-helper",
          permissions: frame.permissions ?? this.snapshot.permissions,
          swallow: frame.native ? (frame.permissions?.swallow ?? frame.swallow ?? this.snapshot.swallow) : null,
        });
        // The helper went away in the middle of a capture: end it now, with its own result.
        if (!frame.native) this.endCapture({ kind: "error", code: "native_lost" });
        break;
      case "hold":
        // Hold events from a native side that said native:false are not trusted.
        if (!this.snapshot.native) break;
        if (this.holdListeners.size > 0) for (const listener of this.holdListeners) listener(frame.id, frame.phase);
        else this.events.onHold(frame.id, frame.phase);
        break;
      case "captureReady":
        if (this.capture) {
          this.deps.clearTimer(this.capture.readyTimer);
          this.capture.handlers.onReady?.();
        }
        break;
      case "capturePressed":
        this.capture?.handlers.onPressed?.(frame.keys);
        break;
      case "captureTap":
        this.capture?.handlers.onTap?.(frame.count, frame.token);
        break;
      case "inserted": {
        const pending = this.inserts.get(frame.id);
        if (!pending) break;
        this.inserts.delete(frame.id);
        this.deps.clearTimer(pending.timer);
        pending.resolve({ ok: frame.ok, method: frame.method ?? null, reason: frame.reason ?? null });
        break;
      }
      case "captured":
        this.endCapture({ kind: "captured", chord: frame.chord });
        break;
      case "captureCancelled":
        this.endCapture(this.capture?.refusal ? { kind: "refused", code: this.capture.refusal } : { kind: "cancelled" });
        break;
      case "error":
        // Two codes are not failures of the capture (ADR-041): a 5th key or a 7th tap is ignored and the capture goes on;
        // one tap is held back until the helper's `captureCancelled`, so a restart cannot be cancelled by it.
        if (frame.code === "capture_too_many") {
          this.capture?.handlers.onNotice?.("capture_too_many");
          break;
        }
        if (frame.code === "capture_single_tap" && this.capture) {
          this.capture.refusal = frame.code;
          break;
        }
        this.set({ lastError: frame.message ?? frame.code, lastErrorCode: frame.code });
        this.endCapture({ kind: "error", code: frame.code });
        break;
    }
  }

  /** Dev and screenshots only: handles a frame as if the native side had sent it. */
  injectFrame(frame: unknown) {
    this.receive(JSON.stringify(frame));
  }

  private sendRaw(message: Record<string, unknown>): boolean {
    if (!this.socket || !this.snapshot.connected) return false;
    try {
      this.socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  private sendConfig(config: BridgeConfig) {
    this.sendRaw({ type: "configure", dictate: config.dictate, talk: config.talk, enabled: config.enabled });
  }

  /** Remembers the config and sends it now and after every reconnect. */
  configure(config: BridgeConfig) {
    const same =
      this.config?.dictate === config.dictate &&
      this.config.talk === config.talk &&
      this.config.enabled === config.enabled;
    this.config = config;
    if (!same) this.sendConfig(config);
  }

  /** Shows the dictation state over other apps. Repeats are dropped: the voice state changes with every level. */
  indicate(phase: IndicatorPhase) {
    if (!this.snapshot.native || phase === this.indicated) return;
    this.indicated = phase;
    this.sendRaw({ type: "indicate", phase });
  }

  requestPermissions() {
    this.sendRaw({ type: "requestPermissions" });
  }

  refreshPermissions() {
    this.sendRaw({ type: "permissions" });
  }

  private endCapture(result: CaptureResult) {
    const pending = this.capture;
    if (!pending) return;
    this.capture = undefined;
    this.deps.clearTimer(pending.timer);
    this.deps.clearTimer(pending.readyTimer);
    pending.resolve(result);
  }

  /** Ends the capture on the page side and tells the helper to stop. */
  private abortCapture(result: CaptureResult) {
    if (!this.capture) return;
    this.sendRaw({ type: "cancelCapture" });
    this.endCapture(result);
  }

  /**
   * Hold events for the Test mode of the settings page. While a listener exists, the voice loop gets no hold events,
   * so a test never opens the microphone. Returns the function that removes the listener.
   */
  listenHolds(listener: (id: HoldId, phase: HoldPhase) => void): () => void {
    this.holdListeners.add(listener);
    return () => void this.holdListeners.delete(listener);
  }

  clearError() {
    if (this.snapshot.lastError !== null || this.snapshot.lastErrorCode !== null) this.set({ lastError: null, lastErrorCode: null });
  }

  /**
   * Records the next chord the person holds, in the helper (no browser key events). Resolves once, never rejects.
   * A newer call ends the older one as cancelled. The helper says `captureReady` when it hears keys and then echoes
   * the held keys through `handlers`. The 15 s limit ends as `timeout`. `mode` is optional (the helper uses auto).
   */
  captureChord(handlers: CaptureHandlers = {}, mode?: CaptureMode): Promise<CaptureResult> {
    if (!this.snapshot.native) return Promise.resolve({ kind: "error", code: "native_absent" });
    this.endCapture({ kind: "cancelled" });
    this.clearError();
    return new Promise((resolve) => {
      const timer = this.deps.setTimer(() => this.abortCapture({ kind: "timeout" }), CAPTURE_TIMEOUT_MS);
      const readyTimer = this.deps.setTimer(
        () => this.abortCapture({ kind: "error", code: "no_ready" }),
        CAPTURE_READY_TIMEOUT_MS,
      );
      this.capture = { resolve, timer, readyTimer, handlers };
      if (!this.sendRaw(mode === undefined ? { type: "captureChord" } : { type: "captureChord", mode })) this.endCapture({ kind: "error", code: "bridge_closed" });
    });
  }

  /** Stops a native capture. The pending `captureChord` resolves as cancelled. */
  cancelCapture() {
    this.abortCapture({ kind: "cancelled" });
  }

  /** Types text into the front app. Resolves with the native answer, never rejects. */
  insert(text: string): Promise<InsertResult> {
    if (!this.snapshot.native)
      return Promise.resolve({ ok: false, method: null, reason: "native_absent" });
    const id = this.deps.randomId();
    return new Promise((resolve) => {
      const timer = this.deps.setTimer(() => {
        this.inserts.delete(id);
        resolve({ ok: false, method: null, reason: "timeout" });
      }, INSERT_TIMEOUT_MS);
      this.inserts.set(id, { resolve, timer });
      if (!this.sendRaw({ type: "insert", id, text })) {
        this.inserts.delete(id);
        this.deps.clearTimer(timer);
        resolve({ ok: false, method: null, reason: "bridge_closed" });
      }
    });
  }
}
