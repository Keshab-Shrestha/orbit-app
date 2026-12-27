import { getEnvironmentTtsStatus, getEnvironmentTtsStreamUrl } from "@orbit/client-runtime/voice-input";
import type { PreparedConnection } from "@orbit/client-runtime/connection";
import { useCallback, useSyncExternalStore } from "react";

import { runEnvironmentSpeech } from "./runEnvironmentSpeech";
import { SpeechOutPlayer, type AudioLike } from "./speechOutPlayer";

// One player for the whole app, so a new "Read aloud" stops the one before it.
let player: SpeechOutPlayer | undefined;
const getPlayer = () =>
  (player ??= new SpeechOutPlayer({
    createSocket: (url) => new WebSocket(url) as never,
    createAudio: () => new AudioContext() as unknown as AudioLike,
  }));

/** Resolves when nothing is playing any more, or at once when `signal` aborts. */
export function waitForSpeechIdle(signal: AbortSignal): Promise<void> {
  const p = getPlayer();
  return new Promise((resolve) => {
    if (p.getSnapshot().phase === "idle" || signal.aborted) return resolve();
    const done = () => {
      unsubscribe();
      signal.removeEventListener("abort", done);
      resolve();
    };
    const unsubscribe = p.subscribe(() => p.getSnapshot().phase === "idle" && done());
    signal.addEventListener("abort", done, { once: true });
  });
}

export const READ_ALOUD_NEEDS_VOICE =
  "Read aloud needs the voice pack. Download it in Settings, Voice.";

export type ReadAloudRequest = {
  readonly signal?: AbortSignal;
  readonly key: string;
  readonly text: string;
  readonly voice: string;
  readonly speed: number;
  readonly prepared: PreparedConnection;
};

/** Read-aloud state and controls. Playback is manual: nothing is read unless the person asks. */
export function useSpeechOut(trackLevel = false) {
  const p = getPlayer();
  const state = useSyncExternalStore(p.subscribe, trackLevel ? p.getSnapshot : p.getControls, p.getControls);
  const speak = useCallback(async (request: ReadAloudRequest) => {
    const status = await runEnvironmentSpeech(getEnvironmentTtsStatus(request.prepared));
    if (request.signal?.aborted) return;
    if (!status.installed) throw new Error(READ_ALOUD_NEEDS_VOICE);
    await getPlayer().speak({
      key: request.key,
      text: request.text,
      voice: request.voice,
      speed: request.speed,
      url: () => runEnvironmentSpeech(getEnvironmentTtsStreamUrl(request.prepared)),
    });
    // The player keeps a failure in its state instead of throwing.
    const { error } = getPlayer().getSnapshot();
    if (error) throw new Error(error);
  }, []);
  const stop = useCallback(() => getPlayer().stop(), []);
  return { ...state, speak, stop, setPaused: p.setPaused };
}

