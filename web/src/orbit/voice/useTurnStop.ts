import { blockingVoiceDialog } from "./voiceDialog";
import { useLayoutEffect, useState } from "react";
import { VoiceConfirmation } from "./confirmation";
import { shortcutSpeech } from "./shortcutActions";
import { useVoiceActions, useVoiceTarget } from "./voiceActions";

export function useTurnStop(target: {
  thread: string; run: string; label: string; interrupt: () => Promise<void>;
} | null) {
  const [gate] = useState(() => new VoiceConfirmation());
  const revision = target && JSON.stringify([target.thread, target.run, target.label]);
  useVoiceTarget(revision);
  useLayoutEffect(() => () => gate.cancel(), [gate, revision]);
  useVoiceActions(!target || !revision ? [] : [
    { phrases: shortcutSpeech["thread.stop"], run: () => {
      gate.request(revision);
      return "Interrupt the current turn in " + target.label + "? This targets one chat. Say confirm turn stop or keep working.";
    } },
    { phrases: ["confirm turn stop"], run: async () => {
      if (!gate.consume(revision) || blockingVoiceDialog())
        return "Preview the current turn again.";
      await target.interrupt();
      return "Interrupt requested for " + target.label + ". Check the turn status.";
    } },
    { phrases: ["keep working", "cancel turn stop"], run: () => { gate.cancel(); return "No interruption requested."; } },
  ]);
}
