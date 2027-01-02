import { PersonalBriefingReminder } from "../overview/PersonalBriefing";
import {useCompanionActivity} from "./useCompanionActivity";
import {CompanionCommands} from "./DesktopCompanion";
import {beginOperation} from "../setup/operations";
import {noteExecution} from "../setup/assignments";
import {TrialMonitor} from "../helpers/ImprovementEvidence";
import {ChatResearchWriter} from "../knowledge/ChatResearch";
import { voiceInstantCommand } from "../computer/instant";
import { quickChat } from "../mini/quickChat";
import { environmentThreadDetails } from "../../state/threads";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {MacCommandBar} from "./CommandInspector";
import { macDesktop, macHost } from "../../lib/macDefaults";
import { traceCommand,clearTrace } from "./actionTrace";
import { clearObservation } from "./screenChanges";
import { ScreenControls } from "./ScreenControls";
import { activeDialog } from "./voiceDialog";
import { usePhoneLayout } from "../usePhoneLayout";
import { PhoneVoice } from "./PhoneVoice";
import { isPhoneGateway } from "../phoneGateway";
import { beginShortcut, clearCommandHistory } from "./commandHistory";
import { normalizeSpeech } from "./voiceActions";
import { cancelPendingConfirmation } from "./confirmation";
import { useVoiceTarget, voiceTargetRevision } from "./voiceActions";
import { commandsEnabled, useCommandsEnabled } from "./commandPreferences";
import { spokenText } from "./spokenText";
import { isQuiet, quietHours, narration } from "./narration";
// Mounts once at the app root. Wires the real microphone capture, speech to text, the composer
// send path, speech out and the native bridge into the voice loop controller.
import * as Option from "effect/Option";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useClientSettings } from "../../hooks/useSettings";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { READ_ALOUD_NEEDS_VOICE, useSpeechOut, waitForSpeechIdle } from "../../speech/useSpeechOut";
import { useEnvironmentSpeechInput } from "../../speech/useEnvironmentSpeechInput";
import { usePrimaryEnvironment,usePrimaryEnvironmentId } from "../../state/environments";
import { useThreadProjection,useThreadShells } from "../../state/entities";
import { usePreparedConnection } from "../../state/session";
import { toastManager } from "../../components/ui/toast";
import { chordLabel, parseChord, DEFAULT_DICTATE_CHORD, DEFAULT_TALK_CHORD } from "./chords";
import { companionVoicePhase, publishCompanionVoice, type CompanionCharacter } from "./companionVoice";
import { activeComposerSink, insertIntoFocusedField, waitForComposerSink } from "./composerSink";
import { bridgeUrl, NativeBridge, type HoldId } from "./nativeBridge";
import { ReplyWatch, type TurnItemLike } from "./replyWatch";
import { dictationPhase, noticePhase } from "./dictationIndicator";
import { noticeText } from "./voiceNotices";
import { VoiceController, voiceFailure, type VoiceDeps } from "./voiceController";
import type { VoiceMode, VoiceNotice, VoiceState } from "./voiceLoop";
import { setVoiceRuntime, useBridgeSnapshot, useVoiceState } from "./voiceRuntime";
import { useOrbitCommands } from "./useOrbitCommands";
import { VoicePill } from "./VoicePill";

const REPLY_SETTLE_MS = 1500;
const NEW_THREAD_WAIT_MS = 4000;
const OWNER_KEY = "voice-loop";
const PREPARE_WAIT_MS = 3000;
let insertCounter = 0;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const chordOrDefault = (value: string, fallback: string) => {
  const checked = parseChord(value);
  return checked.ok ? checked.chord.canonical : fallback;
};

function phoneResumeTarget(){
 if(!isPhoneGateway())return "";
 if(location.hash.startsWith("#resume-orbit="))return location.hash.slice("#resume-orbit=".length);
 try {
   const raw=sessionStorage.getItem("orbit21-resume");
   if(!raw)return "";
   const saved=JSON.parse(raw);
   if(typeof saved.id==="string" && Date.now()>=saved.at && Date.now()-saved.at<120000)return saved.id;
 }catch{}
 return "";
}
export function VoiceLoopHost() {
  const phoneLayout = usePhoneLayout();
  const settings = useClientSettings();
  const command = useOrbitCommands();
  const enabled = useCommandsEnabled();
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const connected=usePrimaryEnvironment()?.connection.phase==="connected";
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const routeRef = useThreadRouteRef();
  useVoiceTarget(JSON.stringify([environmentId, routeRef, enabled,connected]));
  const context = JSON.stringify([environmentId,routeRef,enabled]);
  useEffect(()=>()=>cancelPendingConfirmation(),[context]);
  const projection = useThreadProjection(routeRef);
  const newThread = useHandleNewThread();
  const { startScratchThread } = useScratchProject();
  const speechOut = useSpeechOut(true);
  const scratch = useRef<{ resolve: (text: string) => void; reject: (error: unknown) => void; text?: string } | null>(null);

  const speech = useEnvironmentSpeechInput({
    environmentId: environmentId as NonNullable<typeof environmentId>,
    ownerKey: OWNER_KEY,
    disabled: environmentId === null,
    offerSetup: false,
    cleanup: false,
    readDraft: () => ({ text: "", selection: { start: 0, end: 0 } }),
    commitDraft: (text) => {
      if (scratch.current) scratch.current.text = text;
    },
  });

  const latest = useRef({ command, settings, speech, prepared, projection, newThread, speechOut, navigate, startScratchThread, environmentId });
  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- publishes the committed props to the long-lived controller
  useEffect(() => {
    latest.current = { command, settings, speech, prepared, projection, newThread, speechOut, navigate, startScratchThread, environmentId };
  });
  const watch = useRef(new ReplyWatch());
  const controllerRef = useRef<VoiceController | null>(null);
  useEffect(() => {
    if (!enabled && controllerRef.current?.getSnapshot().mode === "command") controllerRef.current.abort();
  }, [enabled]);
  useEffect(()=>{
    if(isPhoneGateway()&&!connected){
      window.dispatchEvent(new Event("orbit-phone-disconnected"));
    }
  },[connected]);
  const bridgeRef = useRef<NativeBridge | null>(null);

  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- feeds the reply watch from the thread projection
  useEffect(() => {
    watch.current.update((projection?.projection.turnItems ?? []) as readonly TurnItemLike[]);
  }, [projection]);

  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- meter level and capture state flow into the controller
  useEffect(() => {
    controllerRef.current?.level(speechOut.key === "voice-loop" ? speechOut.level : speech.level);
  }, [speech.level, speechOut.level, speechOut.key]);

  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- turns capture state changes into the awaited transcript
  useEffect(() => {
    const pending = scratch.current;
    if (speech.state.phase === "idle" && pending) {
      scratch.current = null;
      pending.resolve(pending.text ?? "");
    } else if (speech.state.phase === "error") {
      if (pending) {
        scratch.current = null;
        pending.reject(voiceFailure(speech.state.error ?? "Voice input failed.", "stt_failed"));
      } else if (controllerRef.current?.getSnapshot().phase === "listening") {
        controllerRef.current.dispatch({
          type: "captureFailed",
          message: speech.state.error ?? "The microphone stopped.",
          notice: "stt_failed",
        });
      }
    }
  }, [speech.state]);

  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- owns the controller, the bridge and the runtime registration
  useEffect(() => {
    let ttsHinted = false;
    let captureLocation = "";
    let capturedDialog = activeDialog();
    let capturedTarget = voiceTargetRevision();
    let capturedCommands = false;
    let microphoneRevision = Symbol();
    let transcriptionStart:number|undefined;
    let lastReceipt: { target: symbol; text: string; href: string; expires: number } | undefined;
    let interruptedReply: typeof lastReceipt;
    let expiry: ReturnType<typeof setTimeout>|undefined;
    function clearInterrupted(){
      clearTimeout(expiry);
      interruptedReply=undefined;
    }
    let announcement: AbortController | undefined;
    function stopNarration() {
      announcement?.abort();
      if (latest.current.speechOut.key === "team-update") latest.current.speechOut.stop();
    }
    let lastMode: VoiceMode | null = null;
    const notify = (notice: VoiceNotice) => {
      const phase = lastMode === "dictate" ? noticePhase(notice) : null;
      if (phase) bridgeRef.current?.indicate(phase);
      if (notice.kind === "tts_missing") {
        if (ttsHinted) return;
        ttsHinted = true;
      }
      const text = noticeText(notice);
      if (!text) return;
      toastManager.add({
        type: text.type,
        title: text.title,
        ...(text.description ? { description: text.description } : {}),
        ...(text.settingsLink
          ? {
              actionProps: {
                children: "Open settings",
                onClick: () => void latest.current.navigate({ to: "/settings/voice" }),
              },
            }
          : {}),
      });
    };


    let quickReply: Awaited<ReturnType<typeof quickChat>> | undefined;
    const deps: VoiceDeps = {
      now: () => performance.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      capture: {
        start: async () => {
          stopNarration();
          latest.current.speechOut.stop();
          microphoneRevision = Symbol();
          transcriptionStart=undefined;
          capturedCommands = commandsEnabled();
          captureLocation = window.location.href;
          capturedDialog = activeDialog();
          capturedTarget = voiceTargetRevision();
          const { speech: s } = latest.current;
          if (!s.available) throw voiceFailure("Voice is not set up.", "setup_needed");
          if (s.status && (!s.status.supported || s.status.state === "missing-model"))
            throw voiceFailure("Voice model not installed.", "model_missing");
          await s.start();
        },
        finish: async () => {
          const revision = microphoneRevision;
          const { speech: s } = latest.current;
          for (let waited = 0; latest.current.speech.state.phase === "preparing" && waited < PREPARE_WAIT_MS; waited += 50)
            await sleep(50);
          if (revision !== microphoneRevision || latest.current.speech.state.phase === "idle") return "";
          const result = new Promise<string>((resolve, reject) => {
            scratch.current = { resolve, reject };
          });
          transcriptionStart=performance.now();
          void s.stop();
          const finish=macDesktop?beginOperation("Voice","Transcription","Selected voice service"):null;
          const transcript=await result.catch(error=>{finish?.("Failed","Recognition failed");throw error});
          if(finish?.(transcript?"Completed":"Interrupted",transcript?"Transcript ready":"No transcript")&&transcript&&s.status?.supported)noteExecution("Recognition","Speech service",s.status.modelId,null);
          return transcript;
        },
        cancel: () => {
          microphoneRevision = Symbol();
          scratch.current?.resolve("");
          scratch.current = null;
          latest.current.speech.cancel();
        },
      },
      command: async (text, signal) => {

        if (capturedDialog !== activeDialog() || captureLocation !== window.location.href || capturedTarget !== voiceTargetRevision()) {
          throw new Error("The active screen changed. Repeat the request on the intended screen.");
        }
        if (signal.aborted) return "";
        if (capturedCommands !== commandsEnabled()) return "Voice preferences changed. Please try again.";
        if (!capturedCommands) return controller.getSnapshot().mode === "command" ? "Voice commands are off." : null;
        if(["read interrupted reply","repeat interrupted reply","restart reading"].includes(normalizeSpeech(text))){
          const saved=interruptedReply;
          clearInterrupted();
          return saved && saved.target===capturedTarget && saved.href===captureLocation && saved.expires>Date.now()
            ? saved.text : "No recent interrupted reply here.";
        }
        if (/^(?:orbit,? )?(?:repeat|repeat that|repeat the last result|say that again)[.?!]?$/i.test(text.trim())) {
          return lastReceipt && lastReceipt.target === capturedTarget && lastReceipt.href === captureLocation && lastReceipt.expires > Date.now()
            ? lastReceipt.text : "No recent response on this screen.";
        }
        const finish = beginShortcut(normalizeSpeech(text));
        let result: string | null;
        try {
          result = await traceCommand(mark=>latest.current.command(text, signal,mark),signal,"Voice",
            controller.getSnapshot().mode==="talk",transcriptionStart===undefined?undefined:Math.round(performance.now()-transcriptionStart));
          finish?.(signal.aborted ? "Canceled" : "Responded");
        } catch (error) {
          finish?.(signal.aborted ? "Canceled" : "Failed");
          throw error;
        }
        if (result === null && macDesktop && controller.getSnapshot().mode === "talk") {
          result = await voiceInstantCommand(text, signal, capturedCommands, commandsEnabled(),
            capturedDialog === activeDialog() && captureLocation === window.location.href && capturedTarget === voiceTargetRevision());
        }
        if (!result || signal.aborted) return result;
        const receipt = spokenText(result);
        lastReceipt = { target: voiceTargetRevision(), text: receipt, href: window.location.href, expires: Date.now() + 30_000 };
        toastManager.add({ title: /^set field to\b/.test(normalizeSpeech(text)) ? "Field edit" : spokenText(text), description: receipt.slice(0, 500) });
        return receipt;
      },
      sendTalk: async (text,signal) => {
        if(signal.aborted)return;
        quickReply = undefined;
        if (macDesktop) {
          quickReply = await quickChat(latest.current.environmentId, { text, signal });
          return;
        }
        let sink = activeComposerSink();
        if (!sink) {
          const current = latest.current;
          const project = current.newThread.defaultProjectRef;
          if (project) await current.newThread.handleNewThread(project);
          else if (current.environmentId) await current.startScratchThread(current.environmentId);
          sink = await waitForComposerSink(NEW_THREAD_WAIT_MS);
        }
        if(signal.aborted)return;
        if (!sink) throw new Error("Could not prepare a chat for Orbit Talk.");
        watch.current.update((latest.current.projection?.projection.turnItems ?? []) as readonly TurnItemLike[]);
        watch.current.markSent();
        await sink.sendText(text);
      },
      awaitReply: async (signal) => {
        const timers = {
          set: (fn: () => void, ms: number) => setTimeout(fn, ms),
          clear: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>),
        };
        const sent = quickReply;
        quickReply = undefined;
        if (!sent) return watch.current.wait(signal, REPLY_SETTLE_MS, timers);
        if (signal.aborted) return null;
        // Watch only this Quick Chat turn. A reply from the foreground project
        // or an older voice question must never be read in its place.
        const reply = new ReplyWatch();
        reply.markSent();
        const stop = appAtomRegistry.subscribe(environmentThreadDetails.threadAtom(sent.ref), thread => {
          const items = thread?.projection.turnItems ?? [];
          const index = items.findIndex(item => item.type === "user_message" && item.messageId === sent.messageId);
          if (index < 0) return;
          const following = items.slice(index + 1);
          const next = following.findIndex(item => item.type === "user_message");
          reply.update((next < 0 ? following : following.slice(0, next)) as readonly TurnItemLike[]);
        }, { immediate: true });
        return reply.wait(signal, REPLY_SETTLE_MS, timers).finally(stop);
      },
      insert: async (text) => {
        const bridge = bridgeRef.current;
        if (bridge?.getSnapshot().native) {
          const result = await bridge.insert(text);
          return { ok: result.ok, reason: result.reason };
        }
        if (insertIntoFocusedField(document, text)) return { ok: true, reason: null };
        const sink = activeComposerSink();
        if (sink?.insertText(text)) return { ok: true, reason: null };
        return { ok: false, reason: "no_field" };
      },
      speak: async (text, signal) => {
        const { prepared: connection, settings: current, speechOut: out } = latest.current;
        if (!connection) throw voiceFailure("No voice service.", "tts_missing");
        const target=voiceTargetRevision(),href=location.href;
        const remember=()=>{
          if(document.hidden||target!==voiceTargetRevision()||href!==location.href||!commandsEnabled())return;
          clearInterrupted();
          interruptedReply={target,href,text:spokenText(text),expires:Date.now()+30000};
          expiry=setTimeout(clearInterrupted,30000);
        };
        signal.addEventListener("abort",remember,{once:true});
        return (async () => {
          try {
            const finish=macDesktop?beginOperation("Voice","Read aloud","Selected output voice"):null;
            const recorded=await out.speak({
              key: "voice-loop",
              signal,
              text: spokenText(text),
              voice: current.ttsVoice,
              speed: current.ttsSpeed,
              prepared: connection,
            }).then(()=>waitForSpeechIdle(signal)).then(()=>finish?.(signal.aborted?"Cancelled":"Completed","Playback ended"),error=>{finish?.(signal.aborted?"Cancelled":"Failed","Playback stopped");throw error});
            if(recorded&&!signal.aborted)noteExecution("Read aloud","Voice",current.ttsVoice,null);
          } catch (error) {
            if (error instanceof Error && error.message === READ_ALOUD_NEEDS_VOICE)
              throw voiceFailure(error.message, "tts_missing");
            throw error;
          }
        })().finally(() => {
          signal.removeEventListener("abort", remember);
        });
      },
      stopSpeech: () => latest.current.speechOut.stop(),
      speakAnswers: () => latest.current.settings.voiceSpeakAnswers,
      notify,
    };

    const controller = new VoiceController(deps);
    const heldMode: { current: VoiceMode | null } = { current: null };
    const modeOf = (id: HoldId): VoiceMode => (id === "talk" ? "talk" : "dictate");
    const bridge = new NativeBridge(
      {
        url: bridgeUrl(window.location),
        createSocket: (url) => new WebSocket(url) as never,
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
        randomId: () => {
          insertCounter += 1;
          return `voice-${insertCounter}-${Date.now().toString(36)}`;
        },
      },
      {
        onHold: (id, phase) => {
          const mode = modeOf(id);
          if (phase === "down") {
            if (heldMode.current && heldMode.current !== mode) return;
            heldMode.current = mode;
            controller.holdDown(mode);
          } else if (heldMode.current === mode) {
            heldMode.current = null;
            if (phase === "up") controller.holdUp();
            else controller.holdCancel();
          }
        },
      },
    );
    controllerRef.current = controller;
    bridgeRef.current = bridge;
    controller.subscribe(() => {
      const voice = controller.getSnapshot();
      lastMode = voice.mode ?? lastMode;
      bridge.indicate(dictationPhase(voice));
    });
    function announce(text: string, manual = false) {
      const { prepared, settings, speechOut } = latest.current;
      if (document.hidden || (!manual && (!settings.voiceSpeakAnswers || narration() === "Silent" || isQuiet(quietHours(), new Date().getHours())))) return;
      if (!prepared || controller.getSnapshot().phase !== "idle" || speechOut.phase !== "idle") {
        if (manual) toastManager.add({ title: prepared ? "Finish the current voice session first." : "Connect a voice service first." });
        return;
      }
      announcement?.abort();
      announcement = new AbortController();
      void speechOut.speak({
        key: "team-update", text: spokenText(text), prepared, signal: announcement.signal,
        voice: settings.ttsVoice, speed: settings.ttsSpeed,
      }).catch(() => notify({ kind: "tts_missing" }));
    }
    const visibilityChanged = () => {
      stopNarration();
      if (document.hidden) {
        clearInterrupted();
        lastReceipt = undefined;
        clearCommandHistory();
        clearTrace();clearObservation();
        cancelPendingConfirmation();
      }
      if (document.hidden && (controller.getSnapshot().mode === "command" || isPhoneGateway())) controller.abort();
    };
    const interrupted=()=>{
      if(!isPhoneGateway())return;
      const active=controller.getSnapshot().phase!=="idle";
      cancelPendingConfirmation();
      controller.abort();
      stopNarration();
      if(active&&!document.hidden)toastManager.add({title:"Audio interrupted. Review the last action before speaking again."});
    };
    const disconnect=()=>{
      cancelPendingConfirmation();
      clearObservation();
      if(isPhoneGateway()){controller.abort();stopNarration();}
      lastReceipt=undefined;clearInterrupted();
    };
    window.addEventListener("orbit-phone-disconnected",disconnect);
    window.addEventListener("offline",disconnect);
    window.addEventListener("pagehide",disconnect);
    window.addEventListener("orbit-audio-interrupted",interrupted);
    document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("orbit-team-narration", stopNarration);
    setVoiceRuntime({ controller, bridge, announce, read: text => announce(text, true), stopNarration });
    if (!isPhoneGateway()) bridge.start();
    if (import.meta.env.DEV) {
      // Dev only: lets a screenshot script show the pill states and fake native frames.
      (window as unknown as Record<string, unknown>).__orbitVoiceDev = {
        setState: (state: VoiceState) => controller.debugSetState(state),
        frame: (frame: unknown) => bridge.injectFrame(frame),
      };
    }
    return () => {
      publishCompanionVoice("connecting", chordLabel(DEFAULT_TALK_CHORD), latest.current.settings.desktopCompanionCharacter);
      window.removeEventListener("orbit-phone-disconnected",disconnect);
      clearInterrupted();
      window.removeEventListener("offline",disconnect);
      window.removeEventListener("pagehide",disconnect);
      clearTrace();clearObservation();
      window.removeEventListener("orbit-audio-interrupted",interrupted);
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.removeEventListener("orbit-team-narration", stopNarration);
      stopNarration();
      setVoiceRuntime(null);
      bridge.stop();
      controller.dispose();
      controllerRef.current = null;
      bridgeRef.current = null;
    };
  }, []);

  // The bridge never gives up, but a sign-in that comes later should not wait for the next retry (ADR-039).
  const signedIn = prepared !== null;
  const [resumeTarget,setResumeTarget]=useState(phoneResumeTarget);
  const candidates=useThreadShells(!!resumeTarget);
  useEffect(()=>{
    if(!signedIn||!connected||!environmentId||!resumeTarget)return;
    const thread=candidates.find(t=>t.environmentId===environmentId&&!t.archivedAt&&!t.deletedAt&&encodeURIComponent(t.id)===resumeTarget);
    if(!thread)return;
    setResumeTarget("");
    try{sessionStorage.removeItem("orbit21-resume")}catch{}
    void navigate({to:"/$environmentId/$threadId",params:{environmentId,threadId:thread.id},replace:true});
  },[signedIn,connected,environmentId,candidates,navigate,resumeTarget]);
  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- connects the native bridge at once when the sign-in session appears
  useEffect(() => {
    if (signedIn && !isPhoneGateway()) bridgeRef.current?.reconnectNow();
  }, [signedIn]);

  const { voicePushEnabled, voiceTalkChord, voiceDictateChord } = settings;
  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- sends the hotkey settings to the native side
  useEffect(() => {
    bridgeRef.current?.configure({
      enabled: voicePushEnabled,
      talk: chordOrDefault(voiceTalkChord, DEFAULT_TALK_CHORD),
      dictate: chordOrDefault(voiceDictateChord, DEFAULT_DICTATE_CHORD),
    });
  }, [voicePushEnabled, voiceTalkChord, voiceDictateChord]);

  return (
    <>
      {signedIn && macDesktop && <><ChatResearchWriter /><TrialMonitor /><PersonalBriefingReminder /></>}
      {signedIn && enabled && macHost && <MacCommandBar />}
      {signedIn && enabled && <ScreenControls />}
      {signedIn && macHost && <CompanionCommands/>}
      <CompanionVoiceStatus
        observeWork={signedIn && macHost}
        character={settings.desktopCompanionCharacter}
        enabled={voicePushEnabled}
        shortcut={chordLabel(chordOrDefault(voiceTalkChord, DEFAULT_TALK_CHORD))}
        recording={speech.state.phase === "recording"}
        canTranscribe={speech.available && speech.status?.supported === true && speech.status.state !== "missing-model"}
      />
      {signedIn && phoneLayout && <PhoneVoice destination={speech.transcriptionEnvironmentLabel} />}
      {(!signedIn || !phoneLayout) && <VoicePill />}
    </>
  );
}

function CompanionVoiceStatus(props: {
  readonly observeWork: boolean;
  readonly character: CompanionCharacter;
  readonly enabled: boolean;
  readonly shortcut: string;
  readonly recording: boolean;
  readonly canTranscribe: boolean;
}) {
  const voice = useVoiceState();
  const bridge = useBridgeSnapshot();
  const phase = companionVoicePhase({
    ...props, voice, native: bridge.native, inputMonitoring: bridge.permissions?.inputMonitoring ?? null,
  });
  const { shortcut, character } = props;
  const activity=useCompanionActivity(props.observeWork);
  useEffect(() => publishCompanionVoice(phase, shortcut, character,activity), [phase, shortcut, character,activity]);
  return null;
}
