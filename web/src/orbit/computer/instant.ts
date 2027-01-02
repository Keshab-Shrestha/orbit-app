import { portableDesktop } from "../../lib/macDefaults";
type Native = { invoke(name: string, data: { words: string }): Promise<unknown> };

export async function voiceInstantCommand(
  words: string, signal: AbortSignal, enabledAtCapture: boolean, enabledNow: boolean, sameTarget: boolean,
): Promise<string | null> {
  signal.throwIfAborted();
  if (!sameTarget) return "The active screen changed. Please try again.";
  if (enabledAtCapture !== enabledNow) return "Voice preferences changed. Please try again.";
  return enabledNow ? instantCommand(words, signal) : null;
}

export async function instantCommand(words: string, signal?: AbortSignal): Promise<string | null> {
  const native = (window as Window & { __TAURI_INTERNALS__?: Native }).__TAURI_INTERNALS__;
  if (portableDesktop || !native || !/^(click|press|scroll|type|open) /i.test(words) || words.length > 500)
    return null;
  signal?.throwIfAborted();
  const receipt = await native.invoke("instant_command", { words }).catch(() => undefined);
  signal?.throwIfAborted();
  if (receipt === null) return null;
  return typeof receipt === "string"
    ? receipt
    : "No confirmation. Check the app before trying again.";
}
