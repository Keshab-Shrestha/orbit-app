// One runtime for the whole app, set by the host that mounts at the root. The composer button,
// the pill and the settings page read it. Without a host (tests, other pages) the hooks return idle.
import { useSyncExternalStore } from "react";

import { NativeBridge, type BridgeSnapshot } from "./nativeBridge";
import { INITIAL_VOICE_STATE, type VoiceState } from "./voiceLoop";
import type { VoiceController } from "./voiceController";

export interface VoiceRuntime {
  readonly stopNarration: () => void;
  readonly read: (text: string) => void;
  readonly announce: (text: string) => void;
  readonly controller: VoiceController;
  readonly bridge: NativeBridge;
}

let runtime: VoiceRuntime | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function setVoiceRuntime(next: VoiceRuntime | null) {
  runtime = next;
  for (const listener of listeners) listener();
}

export const getVoiceRuntime = () => runtime;
export const useVoiceRuntime = () => useSyncExternalStore(subscribe, getVoiceRuntime, () => null);

const noopSubscribe = () => () => undefined;
const NO_BRIDGE: BridgeSnapshot = { native: false, connected: false, permissions: null, swallow: null, link: "connecting", lastError: null, lastErrorCode: null };

export function useVoiceState(): VoiceState {
  const current = useVoiceRuntime();
  return useSyncExternalStore(
    current?.controller.subscribe ?? noopSubscribe,
    current?.controller.getSnapshot ?? (() => INITIAL_VOICE_STATE),
    () => INITIAL_VOICE_STATE,
  );
}

export function useBridgeSnapshot(): BridgeSnapshot {
  const current = useVoiceRuntime();
  return useSyncExternalStore(
    current?.bridge.subscribe ?? noopSubscribe,
    current?.bridge.getSnapshot ?? (() => NO_BRIDGE),
    () => NO_BRIDGE,
  );
}
