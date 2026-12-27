import { activeDialog, blockingVoiceDialog } from "./voiceDialog";
import { useLayoutEffect, useState } from "react";
import { VoiceConfirmation } from "./confirmation";
import { shortcutSpeech } from "./shortcutActions";
import { useVoiceActions, useVoiceTarget } from "./voiceActions";

type ConfirmationTarget = {
  revision: string;
  prepare?: () => Promise<boolean>;
  preview: string;
  confirm: string;
  within?: { readonly current: HTMLElement | null };
  execute: () => string | Promise<string>;
};

export function useConfirmedShortcut(
  id: keyof typeof shortcutSpeech,
  target: ConfirmationTarget | null,
) {
  useConfirmedAction(id, shortcutSpeech[id], target);
}

export function useConfirmedAction(
  id: string,
  phrases: string[],
  target: ConfirmationTarget | null,
) {
  const [gate] = useState(() => new VoiceConfirmation());
  const key = target && JSON.stringify([id, target.revision, target.preview]);
  useVoiceTarget(key);
  useLayoutEffect(() => () => gate.cancel(), [gate, key]);
  const blocked = () =>
    target?.within
      ? !target.within.current || !activeDialog()?.contains(target.within.current)
      : blockingVoiceDialog();
  useVoiceActions(
    !target || !key
      ? []
      : [
          {
            phrases,
            run: () => {
              if (blocked()) return "Close the dialog first.";
              const message = target.preview + " Say confirm " + target.confirm + " or cancel " + target.confirm + ".";
              if (!target.prepare) {
                gate.request(key);
                return message;
              }
              // A slow preparation must not authorize confirmation or supersede a newer request.
              const preparing = "preparing:" + key;
              const token = gate.request(preparing);
              return target.prepare().then((ready) => {
                if (!gate.pending(preparing, token)) return "Review this change again.";
                if (!ready || blocked()) {
                  gate.cancel();
                  return "Could not prepare this change. Refresh the current state.";
                }
                gate.request(key);
                return message;
              });
            },
          },
          {
            phrases: ["confirm " + target.confirm],
            run: () => {
              if (!gate.consume(key) || blocked()) return "Review this action again.";
              return target.execute();
            },
          },
          {
            phrases: ["cancel " + target.confirm],
            run: () => {
              gate.cancel();
              return "Canceled.";
            },
          },
        ],
  );
}
