import type { EnvironmentId } from "@orbit/contracts";
import * as Option from "effect/Option";
import { Square, Volume2Icon } from "lucide-react";
import { memo } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { usePreparedConnection } from "../../state/session";
import { PlaybackToggle } from "../../speech/PlaybackToggle";
import { useSpeechOut } from "../../speech/useSpeechOut";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export const READ_ALOUD_LABEL = "Read aloud";
export const STOP_READING_LABEL = "Stop reading";

export type ReadAloudPhase = "idle" | "loading" | "playing";

/** The button only. `ReadAloudButton` below connects it to the voice service. */
export function ReadAloudButtonView({
  phase,
  onClick,
}: {
  phase: ReadAloudPhase;
  onClick: () => void;
}) {
  const active = phase !== "idle";
  const label = active ? STOP_READING_LABEL : READ_ALOUD_LABEL;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={label}
            aria-pressed={active}
            onClick={onClick}
            type="button"
            size="xs"
            variant="ghost-muted"
          />
        }
      >
        {phase === "loading" ? (
          <Spinner className="size-3" />
        ) : active ? (
          <Square className="size-3 fill-current" />
        ) : (
          <Volume2Icon className="size-3" />
        )}
      </TooltipTrigger>
      <TooltipPopup>
        <p>{label}</p>
      </TooltipPopup>
    </Tooltip>
  );
}

/** Reads one finished assistant message aloud. Only a click starts it. */
export const ReadAloudButton = memo(function ReadAloudButton({
  messageId,
  text,
  environmentId,
}: {
  messageId: string;
  text: string;
  environmentId: EnvironmentId | null;
}) {
  const settings = useClientSettings();
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const speech = useSpeechOut();
  const mine = speech.key === messageId;
  const phase: ReadAloudPhase = mine ? speech.phase : "idle";

  const onClick = () => {
    if (mine && speech.phase !== "idle") return speech.stop();
    if (!prepared) return;
    speech
      .speak({ key: messageId, text, voice: settings.ttsVoice, speed: settings.ttsSpeed, prepared })
      .catch((error: unknown) =>
        toastManager.add({
          type: "error",
          title: "Could not read aloud",
          description: error instanceof Error ? error.message : String(error),
        }),
      );
  };

  if (!prepared) return null;
  return <>
    {phase === "playing" && <PlaybackToggle paused={speech.paused} setPaused={speech.setPaused} />}
    <ReadAloudButtonView phase={phase} onClick={onClick} />
  </>;
});
