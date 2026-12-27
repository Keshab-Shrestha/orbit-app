import {macDesktop} from "../../lib/macDefaults";
import { useEffect, useState } from "react";
import { VoiceConfirmation } from "./confirmation";
import { useVoiceActions, useVoiceTarget } from "./voiceActions";

export function useRecoveryCommands(
  target: { revision: string; title: string; interrupted: boolean } | null,
  recover: () => Promise<boolean>,
) {
  const [confirmation] = useState(() => new VoiceConfirmation());
  useVoiceTarget(target?.revision ?? null);
  useEffect(() => () => confirmation.cancel(), [confirmation, target?.revision]);
  useVoiceActions(!target ? [] : [
    {
      phrases: target.interrupted ? ["resume this run", "resume run", "resume this assignment",...(macDesktop?["resume the same agent"]:[])]
        : ["retry this run", "retry run", "retry this assignment",...(macDesktop?["retry this failed step", "resume the same agent"]:[])],
      run: () => {
        confirmation.request(target.revision);
        return (target.interrupted ? "Resume " : "Retry ") + target.title +
          " with the same agent and checkout. Say confirm recovery within thirty seconds or cancel recovery.";
      },
    },
    { phrases: ["cancel recovery"], run: () => { confirmation.cancel(); return "Recovery canceled."; } },
    { phrases: ["confirm recovery"], run: async () => {
      if (!confirmation.consume(target.revision)) return "Review the current run before confirming recovery.";
      return await recover() ? "Recovery requested for " + target.title : "Recovery unconfirmed. Check the run review.";
    } },
  ]);
}
