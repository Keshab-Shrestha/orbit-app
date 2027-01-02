import { computerName } from "../../lib/macDefaults";
import type { TtsStatus } from "@orbit/contracts";
import { TTS_MAX_SPEED, TTS_MIN_SPEED } from "@orbit/contracts";
import type { PreparedConnection } from "@orbit/client-runtime/connection";
import {
  cancelEnvironmentTtsDownload,
  downloadEnvironmentTts,
  getEnvironmentTtsStatus,
} from "@orbit/client-runtime/voice-input";
import * as Option from "effect/Option";
import { useEffect, useState } from "react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { useSpeechOut } from "../../speech/useSpeechOut";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { Select, SelectGroup, SelectGroupLabel, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import {
  downloadPercent,
  formatMegabytes,
  groupVoicesByLanguage,
  modelState,
  OTHER_LANGUAGES_NOTE,
  TEST_VOICE_SENTENCE,
} from "./readAloudSettings.logic";

const POLL_MS = 1000;
const TEST_KEY = "settings-test-voice";

export type ReadAloudViewProps = {
  readonly status: TtsStatus | null;
  readonly voice: string;
  readonly speed: number;
  readonly testing: boolean;
  readonly onVoice: (voice: string) => void;
  readonly onSpeed: (speed: number) => void;
  readonly onDownload: () => void;
  readonly onCancel: () => void;
  readonly onTest: () => void;
};

/** The whole section as markup. `ReadAloudSettings` below supplies the data. */
export function ReadAloudSettingsView(props: ReadAloudViewProps) {
  const { status } = props;
  const state = status ? modelState(status) : null;
  const groups = status ? groupVoicesByLanguage(status.voices) : [];
  const selected = status?.voices.find((voice) => voice.id === props.voice);
  return (
    <SettingsSection id="voice-read-aloud" title="Read aloud">
      <SettingsRow
        title="Engine"
        description={`Kokoro runs on this ${computerName}. Your text is never sent to a cloud voice service. Read aloud starts only when you press the button on a message.`}
        control={<span className="text-sm text-muted-foreground">Kokoro</span>}
      />
      <SettingsRow
        title="Voice pack"
        description={
          status
            ? `Kokoro 82M, ${formatMegabytes(status.size)}, Apache-2.0 licence. Source: ${status.sourceUrl} (revision ${status.revision.slice(0, 7)}).`
            : "Checking the voice pack."
        }
        status={
          state === "failed" && status?.error ? (
            <span role="alert" className="text-destructive-foreground text-xs">
              {status.error}
            </span>
          ) : state === "downloading" || state === "verifying" ? (
            <span role="status" className="text-xs text-muted-foreground">
              {state === "verifying" ? "Verifying" : `Downloading ${downloadPercent(status!)}%`}
            </span>
          ) : null
        }
        control={
          state === "installed" ? (
            <span className="text-sm text-muted-foreground">Installed</span>
          ) : state === "downloading" || state === "verifying" ? (
            <Button size="xs" variant="outline" type="button" onClick={props.onCancel}>
              Cancel
            </Button>
          ) : (
            <Button size="xs" type="button" disabled={!status} onClick={props.onDownload}>
              {state === "failed" ? "Try again" : `Download (${status ? formatMegabytes(status.size) : "…"})`}
            </Button>
          )
        }
      />
      <SettingsRow
        title="Voice"
        description={selected?.experimental ? "Experimental: English phonemizer only." : "Default is Heart."}
        control={
          <Select
            value={props.voice}
            disabled={!status}
            onValueChange={(value) => value && props.onVoice(value)}
          >
            <SelectTrigger size="sm" aria-label="Read aloud voice" className="max-w-64">
              <SelectValue>{selected ? `${selected.name} (${selected.languageLabel})` : props.voice}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {groups.map((group) => (
                <SelectGroup key={group.label}>
                  <SelectGroupLabel>{group.label}</SelectGroupLabel>
                  {group.voices.map((voice) => (
                    <SelectItem key={voice.id} value={voice.id}>
                      {voice.name}
                      {voice.gender === "female" ? " (female)" : " (male)"}
                      {voice.experimental ? " · experimental" : ""}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title="Speed"
        description={`${props.speed.toFixed(2)}x`}
        control={
          <input
            type="range"
            aria-label="Read aloud speed"
            min={TTS_MIN_SPEED}
            max={TTS_MAX_SPEED}
            step={0.05}
            value={props.speed}
            onChange={(event) => props.onSpeed(Number(event.target.value))}
            className="w-40"
          />
        }
      />
      <SettingsRow
        title="Test voice"
        description={`Reads: "${TEST_VOICE_SENTENCE}"`}
        control={
          <Button
            size="xs"
            variant="outline"
            type="button"
            disabled={state !== "installed"}
            onClick={props.onTest}
          >
            {props.testing ? "Stop" : "Test voice"}
          </Button>
        }
      />
      <SettingsRow title="Other languages" description={OTHER_LANGUAGES_NOTE} />
    </SettingsSection>
  );
}

function useTtsStatus(prepared: PreparedConnection | null) {
  const [status, setStatus] = useState<TtsStatus | null>(null);
  const busy = status?.state === "downloading" || status?.state === "verifying";
  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- polls the sidecar while the panel is open
  useEffect(() => {
    if (!prepared) return;
    let alive = true;
    const load = () =>
      runEnvironmentSpeech(getEnvironmentTtsStatus(prepared)).then(
        (next) => alive && setStatus(next),
        () => undefined,
      );
    void load();
    const timer = busy ? setInterval(load, POLL_MS) : undefined;
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [prepared, busy]);
  return { status, setStatus };
}

/** Read aloud runs on this app's own environment (the local sidecar), not the dictation destination. */
export function ReadAloudSettings() {
  const prepared = Option.getOrNull(usePreparedConnection(usePrimaryEnvironmentId()));
  const settings = useClientSettings();
  const { status, setStatus } = useTtsStatus(prepared);
  const speech = useSpeechOut();
  if (!prepared) return null;
  const run = (action: () => Promise<TtsStatus>) =>
    action().then(setStatus, (error: unknown) =>
      toastManager.add({
        type: "error",
        title: "Read aloud",
        description: error instanceof Error ? error.message : String(error),
      }),
    );
  const testing = speech.key === TEST_KEY && speech.phase !== "idle";
  return (
    <ReadAloudSettingsView
      status={status}
      voice={settings.ttsVoice}
      speed={settings.ttsSpeed}
      testing={testing}
      onVoice={(ttsVoice) => void updateClientSettings({ ttsVoice })}
      onSpeed={(ttsSpeed) => void updateClientSettings({ ttsSpeed })}
      onDownload={() => void run(() => runEnvironmentSpeech(downloadEnvironmentTts(prepared)))}
      onCancel={() => void run(() => runEnvironmentSpeech(cancelEnvironmentTtsDownload(prepared)))}
      onTest={() => {
        if (testing) return speech.stop();
        speech
          .speak({ key: TEST_KEY, text: TEST_VOICE_SENTENCE, voice: settings.ttsVoice, speed: settings.ttsSpeed, prepared })
          .catch((error: unknown) =>
            toastManager.add({
              type: "error",
              title: "Could not play the test voice",
              description: error instanceof Error ? error.message : String(error),
            }),
          );
      }}
    />
  );
}
