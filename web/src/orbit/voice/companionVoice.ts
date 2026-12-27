import type { Activity } from "./companionActivity";
import type { VoiceState } from "./voiceLoop";
import type { ClientSettings } from "@orbit/contracts";

export type CompanionCharacter = ClientSettings["desktopCompanionCharacter"];

export function companionVoicePhase(input: {
  readonly voice: Pick<VoiceState, "mode" | "phase">;
  readonly recording: boolean;
  readonly enabled: boolean;
  readonly native: boolean;
  readonly inputMonitoring: boolean | null;
  readonly canTranscribe: boolean;
}) {
  if (
    (input.voice.mode === "talk" || input.voice.mode === "command") &&
    input.voice.phase !== "idle"
  ) {
    if (input.voice.phase === "listening" && !input.recording) return "preparing";
    return input.voice.phase;
  }
  if (!input.enabled) return "off";
  if (!input.native || input.inputMonitoring === null) return "connecting";
  if (!input.inputMonitoring) return "permission";
  return input.canTranscribe ? "ready" : "setup";
}

export function publishCompanionVoice(
  phase: ReturnType<typeof companionVoicePhase>,
  shortcut: string,
  character: CompanionCharacter,
  activity?: Activity,
) {
  const desktop = window as Window & {
    __TAURI_INTERNALS__?: {
      invoke(
        command: string,
        args: {
          phase: string;
          shortcut: string;
          character: CompanionCharacter;
          activity?: Activity;
        },
      ): Promise<unknown>;
    };
  };
  void desktop.__TAURI_INTERNALS__
    ?.invoke("companion_voice_state", {
      phase,
      shortcut,
      character,
      ...(activity ? { activity } : {}),
    })
    .catch(() => undefined);
}
