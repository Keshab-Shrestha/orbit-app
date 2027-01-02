import { computerName } from "../../lib/macDefaults";
import { useVoiceActions } from "./voiceActions";
import { featureLabels, setVoiceFeature, useVoiceFeature } from "./features";
import { setCommandsEnabled, useCommandsEnabled } from "./commandPreferences";
import { levels, setNarration, useNarration, setQuietHours, useQuietHours } from "./narration";
import { AdvancedContent } from "../../components/settings/CategoryLayout";
import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { Switch } from "../../components/ui/switch";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { ChordRecorderField, type NativeRecorder } from "./ChordRecorderField";
import { ChordTestRow } from "./ChordTestRow";
import { canonicalChord, DEFAULT_DICTATE_CHORD, DEFAULT_TALK_CHORD } from "./chords";
import type { BridgeLink, BridgeSnapshot, NativeBridge } from "./nativeBridge";
import { PermissionBanner } from "./PermissionBanner";
import { useBridgeSnapshot, useVoiceRuntime } from "./voiceRuntime";

export interface PushToTalkViewProps {
  readonly enabled: boolean;
  readonly talkChord: string;
  readonly dictateChord: string;
  readonly speakAnswers: boolean;
  readonly bridge: BridgeSnapshot;
  readonly onEnabled: (enabled: boolean) => void;
  readonly onTalkChord: (chord: string) => void;
  readonly onDictateChord: (chord: string) => void;
  readonly onSpeakAnswers: (value: boolean) => void;
  readonly onRequestPermissions: () => void;
  /** Set when the Orbit app is attached: Record listens in the native helper. */
  readonly native?: NativeRecorder | null;
  /** Set when the Orbit app is attached: Test mode reads hold events from it. */
  readonly holds?: Pick<NativeBridge, "listenHolds"> | null;
}

const LINK_TITLE: Readonly<Record<Exclude<BridgeLink, "native">, string>> = {
  connecting: "Connecting to the Orbit key helper...",
  offline: "Orbit cannot reach its key helper yet. It keeps trying.",
  "no-helper": "Global hotkeys need the Orbit app",
};

function PermissionStatus(props: { readonly title: string; readonly granted: boolean | null; readonly description: string }) {
  const word = props.granted === null ? "Unknown" : props.granted ? "Granted" : "Missing";
  return <SettingsRow title={props.title} description={props.description} status={<span className="text-muted-foreground text-xs">{word}</span>} />;
}

/** The whole section as markup. `VoicePushToTalkSettings` below supplies the data. */
export function VoicePushToTalkView(props: PushToTalkViewProps) {
  const { bridge } = props;
  const attached = bridge.native;
  const talk = canonicalChord(props.talkChord);
  const dictate = canonicalChord(props.dictateChord);
  const inputMonitoringMissing = attached && bridge.permissions?.inputMonitoring === false;
  const row = (name: "Talk" | "Dictate") => {
    const isTalk = name === "Talk";
    return (
      <ChordRecorderField
        name={name}
        value={isTalk ? talk : dictate}
        defaultChord={isTalk ? DEFAULT_TALK_CHORD : DEFAULT_DICTATE_CHORD}
        other={isTalk ? dictate : talk}
        otherName={isTalk ? "Dictate" : "Talk"}
        native={props.native ?? null}
        linkPending={bridge.link === "connecting"}
        inputMonitoringMissing={inputMonitoringMissing}
        swallow={attached ? bridge.swallow : null}
        onRequestPermissions={props.onRequestPermissions}
        onChange={isTalk ? props.onTalkChord : props.onDictateChord}
        onSwap={(chord) => {
          // This row takes the chord. The other row takes this row's old chord.
          if (isTalk) {
            props.onTalkChord(chord);
            props.onDictateChord(talk);
          } else {
            props.onDictateChord(chord);
            props.onTalkChord(dictate);
          }
        }}
      />
    );
  };
  return (
    <SettingsSection id="voice-push-to-talk" title="Push-to-talk">
      {attached ? null : (
        <SettingsRow
          title={LINK_TITLE[bridge.link === "native" ? "no-helper" : bridge.link]}
          description="In a browser tab, hold the mic button in the chat box to talk. Typing into other apps needs the Orbit app."
          status={<span className="text-muted-foreground text-xs">App not attached</span>}
        />
      )}
      <PermissionBanner permissions={attached ? bridge.permissions : null} onRequest={props.onRequestPermissions} />
      {attached && bridge.lastError ? (
        <p role="status" className="text-muted-foreground text-xs">
          Key helper message: {bridge.lastError}
        </p>
      ) : null}
      <SettingsRow
        title="Push-to-talk hotkeys"
        description={`Hold your keys anywhere on this ${computerName}, or tap one key 2 to 6 times. Release to send. A tap toggle stops with the same taps.`}
        control={
          <Switch
            checked={props.enabled}
            aria-label="Enable push-to-talk hotkeys"
            disabled={!attached}
            onCheckedChange={props.onEnabled}
          />
        }
      />
      <SettingsRow title="Talk" description="Ask Orbit by voice. The answer is sent as a message and read aloud.">
        {row("Talk")}
      </SettingsRow>
      <SettingsRow title="Dictate" description="Type what you say into the app in front.">
        {row("Dictate")}
      </SettingsRow>
      <ChordTestRow talk={talk} dictate={dictate} bridge={attached ? (props.holds ?? null) : null} />
      <SettingsRow
        title="Speak answers"
        description="Read the answer aloud after a Talk turn. Needs the voice pack."
        control={<Switch checked={props.speakAnswers} aria-label="Speak answers" onCheckedChange={props.onSpeakAnswers} />}
      />
      {attached ? (
        <>
          <PermissionStatus
            title="Input Monitoring"
            description="Lets Orbit see the hotkey while another app is in front."
            granted={bridge.permissions?.inputMonitoring ?? null}
          />
          <PermissionStatus
            title="Accessibility"
            description="Lets Orbit type text into other apps."
            granted={bridge.permissions?.accessibility ?? null}
          />
        </>
      ) : null}
    </SettingsSection>
  );
}

function FeatureRow({ feature }: { feature: keyof typeof featureLabels }) {
  const enabled = useVoiceFeature(feature);
  const label = featureLabels[feature];
  useVoiceActions([{
    phrases: [(enabled ? "disable " : "enable ") + label],
    run: () => { setVoiceFeature(feature, !enabled); return label + (enabled ? " off." : " on."); },
  }]);
  return <SettingsRow title={label} description="On this device. Changing this keeps your conversations and running tasks."
    control={<Switch aria-label={label} checked={enabled} onCheckedChange={next => setVoiceFeature(feature, next)} />} />;
}

export function VoicePushToTalkSettings() {
  const settings = useClientSettings();
  const level = useNarration();
  const quiet = useQuietHours();
  const commands = useCommandsEnabled();
  const bridge = useBridgeSnapshot();
  const runtime = useVoiceRuntime();
  const attached = runtime !== null && bridge.native ? runtime : null;
  return (
    <>
      <VoicePushToTalkView
        enabled={settings.voicePushEnabled}
        talkChord={settings.voiceTalkChord || DEFAULT_TALK_CHORD}
        dictateChord={settings.voiceDictateChord || DEFAULT_DICTATE_CHORD}
        speakAnswers={settings.voiceSpeakAnswers}
        bridge={bridge}
        onEnabled={(voicePushEnabled) => void updateClientSettings({ voicePushEnabled })}
        onTalkChord={(voiceTalkChord) => void updateClientSettings({ voiceTalkChord })}
        onDictateChord={(voiceDictateChord) => void updateClientSettings({ voiceDictateChord })}
        onSpeakAnswers={(voiceSpeakAnswers) => void updateClientSettings({ voiceSpeakAnswers })}
        onRequestPermissions={() => runtime?.bridge.requestPermissions()}
        native={
          attached
            ? { start: (handlers, mode) => attached.bridge.captureChord(handlers, mode), cancel: () => attached.bridge.cancelCapture() }
            : null
        }
        holds={attached ? attached.bridge : null}
      />
      <SettingsSection title="Voice commands">
        <SettingsRow title="Control Orbit by voice"
          description="Tap the microphone on the left, speak, then tap again. Try “Voice help” or “What needs me?” Turn off to hide the microphone and send Talk requests directly to chat. Dictation always inserts your words."
          control={<Switch aria-label="Control Orbit by voice" checked={commands} onCheckedChange={setCommandsEnabled} />} />
      </SettingsSection>
      <AdvancedContent>
      <SettingsSection title="Team activity">
        <SettingsRow id="quiet-hours" title="Quiet hours" description="Silence automatic team updates from 10 PM to 8 AM local time. You can still ask for a briefing."
          control={<Switch aria-label="Quiet hours" checked={quiet} onCheckedChange={setQuietHours} />} />
        <SettingsRow id="spoken-updates" title="Spoken updates" description="While viewing a team chat, hear decisions and results with Essential, progress summaries with Briefing, or individual status changes with Live."
          control={<select aria-label="Team narration" value={level} className="rounded-md border bg-background px-3 py-2"
            onChange={event => {
              const next = levels.find(option => option === event.target.value);
              if (next) setNarration(next);
            }}>
            {levels.map(option => <option key={option}>{option}</option>)}
          </select>} />
      </SettingsSection>
      <SettingsSection title="Visual and voice features">
        {(Object.keys(featureLabels) as (keyof typeof featureLabels)[]).map(feature =>
          <FeatureRow key={feature} feature={feature} />)}
      </SettingsSection>
      </AdvancedContent>
    </>
  );
}
