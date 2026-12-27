import {startStage} from "./actionTrace";
// Runs the effects of the voice loop. Everything outside (mic, speech to text, send, speech out,
// clock) is injected, so tests use fakes and never open a microphone.
import {
  INITIAL_VOICE_STATE,
  MAX_RECORDING_MS,
  reduceVoice,
  STT_TIMEOUT_MS,
  type VoiceEffect,
  type VoiceEvent,
  type VoiceMode,
  type VoiceNotice,
  type VoiceNoticeKind,
  type VoiceState,
} from "./voiceLoop";

export const ERROR_SHOWN_MS = 4000;
const REPLY_TIMEOUT_MS = 10 * 60_000;

/** Thrown by capture or speak to name the notice a failure maps to. A plain value, not an Error subclass. */
export interface VoiceFailure {
  readonly _tag: "VoiceFailure";
  readonly message: string;
  readonly notice: VoiceNoticeKind;
}
export const voiceFailure = (message: string, notice: VoiceNoticeKind): VoiceFailure => ({
  _tag: "VoiceFailure",
  message,
  notice,
});
export const isVoiceFailure = (value: unknown): value is VoiceFailure =>
  typeof value === "object" && value !== null && (value as { _tag?: unknown })._tag === "VoiceFailure";

export interface VoiceDeps {
  readonly now: () => number;
  readonly setTimer: (fn: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly capture: {
    /** Starts the microphone. Rejects with VoiceFailure when voice is not set up. */
    start(): Promise<void>;
    /** Stops the microphone and resolves with the transcript. */
    finish(): Promise<string>;
    cancel(): void;
  };
  readonly command?: (text: string, signal: AbortSignal) => Promise<string | null>;
  /** Talk: puts the text into the active chat and sends it as a user message. */
  readonly sendTalk: (text: string, signal: AbortSignal) => Promise<void>;
  /** Resolves with the final assistant text of the turn just sent, or null. */
  readonly awaitReply: (signal: AbortSignal) => Promise<string | null>;
  /** Dictate: types into the front app, or into the focused Orbit input without native. */
  readonly insert: (text: string) => Promise<{ readonly ok: boolean; readonly reason: string | null }>;
  readonly speak: (text: string, signal: AbortSignal) => Promise<void>;
  readonly stopSpeech: () => void;
  readonly speakAnswers: () => boolean;
  readonly notify: (notice: VoiceNotice) => void;
}

export class VoiceController {
  private state: VoiceState = INITIAL_VOICE_STATE;
  private readonly listeners = new Set<() => void>();
  private turn: AbortController | undefined;
  private captureRevision = 0;
  private maxTimer: unknown;
  private errorTimer: unknown;
  private disposed = false;

  constructor(private readonly deps: VoiceDeps) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  getSnapshot = () => this.state;

  holdDown(mode: VoiceMode) {
    this.dispatch({ type: "holdDown", mode, at: this.deps.now() });
  }
  holdUp() {
    this.dispatch({ type: "holdUp", at: this.deps.now() });
  }
  holdCancel() {
    this.dispatch({ type: "holdCancel" });
  }
  level(value: number) {
    this.dispatch({ type: "level", value });
  }
  abort() {
    this.dispatch({ type: "abort" });
  }

  /** Dev and screenshots only: shows a state without running any effect. */
  debugSetState(state: VoiceState) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }

  dispose() {
    this.disposed = true;
    this.dispatch({ type: "abort" });
    this.deps.clearTimer(this.maxTimer);
    this.deps.clearTimer(this.errorTimer);
    this.listeners.clear();
  }

  dispatch(event: VoiceEvent) {
    if (this.disposed && event.type !== "abort") return;
    const before = this.state;
    const { state, effects } = reduceVoice(before, event);
    this.state = state;
    this.syncTimers(before, state);
    for (const effect of effects) this.run(effect);
    if (state !== before) for (const listener of this.listeners) listener();
  }

  private syncTimers(before: VoiceState, after: VoiceState) {
    if (before.phase !== "listening" && after.phase === "listening") {
      this.deps.clearTimer(this.maxTimer);
      this.maxTimer = this.deps.setTimer(
        () => this.dispatch({ type: "tick", at: this.deps.now() }),
        MAX_RECORDING_MS,
      );
    } else if (before.phase === "listening" && after.phase !== "listening") {
      this.deps.clearTimer(this.maxTimer);
    }
    if (after.phase === "error" && before.phase !== "error") {
      this.errorTimer = this.deps.setTimer(() => this.dispatch({ type: "dismissError" }), ERROR_SHOWN_MS);
    } else if (before.phase === "error" && after.phase !== "error") {
      this.deps.clearTimer(this.errorTimer);
    }
  }

  private run(effect: VoiceEffect) {
    switch (effect.type) {
      case "startCapture": {
        const revision = ++this.captureRevision;
        this.deps.capture.start().catch((error: unknown) => {
          if (revision === this.captureRevision) this.fail(error, "stt_failed");
        });
        return;
      }
      case "finishCapture":
        void this.finishCapture();
        return;
      case "cancelCapture":
        this.captureRevision++;
        this.deps.capture.cancel();
        return;
      case "stopSpeech":
        this.deps.stopSpeech();
        return;
      case "abortTurn":
        this.turn?.abort();
        this.turn = undefined;
        return;
      case "notice":
        this.deps.notify(effect.notice);
        return;
      case "deliverTalk":
        void this.deliverTalk(effect.text);
        return;
      case "deliverDictate":
        void this.deliverDictate(effect.text);
        return;
      case "speak":
        void this.speak(effect.text);
        return;
    }
  }

  private fail(error: unknown, fallback: VoiceNoticeKind) {
    const notice = isVoiceFailure(error) ? error.notice : fallback;
    const message = isVoiceFailure(error) || error instanceof Error ? error.message : "Voice failed.";
    this.dispatch({ type: "captureFailed", message, notice });
  }

  private async finishCapture() {
    const revision = this.captureRevision;
    let timer: unknown;
    const timeout = new Promise<never>((_, reject) => {
      timer = this.deps.setTimer(
        () => reject(voiceFailure("Transcription took too long.", "stt_timeout")),
        STT_TIMEOUT_MS,
      );
    });
    try {
      const text = await Promise.race([this.deps.capture.finish(), timeout]);
      if (revision === this.captureRevision) this.dispatch({ type: "transcript", text });
    } catch (error) {
      if (revision !== this.captureRevision) return;
      this.deps.capture.cancel();
      this.fail(error, "stt_failed");
    } finally {
      this.deps.clearTimer(timer);
    }
  }

  private async deliverTalk(text: string) {
    const turn = new AbortController();
    this.turn = turn;
    try {
      if (this.deps.command) {
        const result = await this.deps.command(text, turn.signal);
        if (turn.signal.aborted) return;
        if (result !== null) {
          this.dispatch({ type: "replyFinished", text: result, speak: this.deps.speakAnswers() });
          return;
        }
      }
      if (this.getSnapshot().mode === "command") {
        this.dispatch({ type: "replyFinished", text: "Unknown command. Say voice help to hear available actions.", speak: this.deps.speakAnswers() });
        return;
      }
      this.dispatch({ type:"sending" });
      const sent=startStage(turn.signal,"send");
      try{
        await this.deps.sendTalk(text, turn.signal);
        sent("Accepted");
      }catch(error){sent("Unconfirmed");throw error;}
      if (turn.signal.aborted) return;
      const waited=startStage(turn.signal,"reply");
      this.dispatch({ type: "sendAccepted" });
      const timer = this.deps.setTimer(() => {
        if (turn.signal.aborted || this.turn !== turn) return;
        waited("Timed out");
        turn.abort();
        this.dispatch({type:"sendFailed",message:"Message sent. Voice stopped waiting. Check the chat before sending again."});
      }, REPLY_TIMEOUT_MS);
      let reply:string|null;
      try{
        reply=await this.deps.awaitReply(turn.signal);
        waited(reply?"Received":"No spoken reply");
      }catch(error){waited("Failed");throw error;}
      finally{this.deps.clearTimer(timer);}
      if (turn.signal.aborted) return;
      this.dispatch({ type: "replyFinished", text: reply, speak: this.deps.speakAnswers() });
    } catch (error) {
      if (turn.signal.aborted) return;
      this.dispatch({ type: "sendFailed", message: error instanceof Error ? error.message : "Could not send." });
    }
  }

  private async deliverDictate(text: string) {
    try {
      const result = await this.deps.insert(text);
      if (!result.ok) this.deps.notify({ kind: "insert_failed", detail: result.reason ?? "unknown" });
    } catch {
      this.deps.notify({ kind: "insert_failed", detail: "unknown" });
    }
    this.dispatch({ type: "dictated" });
  }

  private async speak(text: string) {
    const spoken=this.turn?startStage(this.turn.signal,"playback"):undefined;
    const turn = new AbortController();
    this.turn = turn;
    try {
      const cancel=()=>spoken?.("Interrupted");
      turn.signal.addEventListener("abort",cancel,{once:true});
      try {await this.deps.speak(text, turn.signal);spoken?.("Finished");}
      finally {turn.signal.removeEventListener("abort",cancel);}
    } catch (error) {
      spoken?.("Failed");
      if (!turn.signal.aborted && isVoiceFailure(error)) this.deps.notify({ kind: error.notice });
    }
    if (!turn.signal.aborted) this.dispatch({ type: "speechFinished" });
  }
}
