import {isPhoneGateway} from "../phoneGateway";
import { WorkerContextCard } from "./workerContext";
import { usePrimaryEnvironment } from "../../state/environments";
import { TimingRows } from "./CommandInspector";
import { cancelPendingConfirmation, usePendingDecision } from "./confirmation";
import { SpeechGlow, SpeechRing } from "../../motion/OrbitMotion";
import { useEffect, useState } from "react";
import { Sheet, SheetPopup, SheetTitle } from "../../components/ui/sheet";
import { AudioLines, MessageSquare, Mic, Square, X } from "lucide-react";
import { pillModel } from "./pillModel";
import { useCommandExamples,useVoiceActions } from "./voiceActions";
import { useVoiceRuntime, useVoiceState } from "./voiceRuntime";
import { useCommandsEnabled } from "./commandPreferences";

// Keep command capture distinct from sending chat. The existing controller
// owns target changes, interruption, confirmations and spoken receipts.
export function PhoneVoice({ destination }: { destination: string | null }) {
  const examples = useCommandExamples();
  const confirming = usePendingDecision();
  const runtime = useVoiceRuntime();
  const voice = useVoiceState();
  const enabled = useCommandsEnabled();
  const [expanded, setExpanded] = useState(false);
  const primary = usePrimaryEnvironment();
  const [networkDown, setOffline] = useState(() => navigator.onLine === false);
  useEffect(() => {
    const changed = () => setOffline(navigator.onLine === false);
    window.addEventListener("online", changed);
    window.addEventListener("offline", changed);
    return () => {
      window.removeEventListener("online", changed);
      window.removeEventListener("offline", changed);
    };
  }, []);
  const offline = networkDown || primary?.connection.phase !== "connected";
  useVoiceActions(isPhoneGateway()?[{phrases:["show phone dashboard","show remote activity"],run:()=>{
    if(offline)return "Reconnect to your Mac first.";
    if(confirming)return "Resolve the pending confirmation first.";
    window.location.assign("/__orbit/supervise");
    return "Opening team activity.";
  }}]:[]);
  if (!runtime) return null;
  const recording = voice.phase === "listening";
  const busy =
    voice.phase === "speaking" || voice.phase === "thinking" || voice.phase === "transcribing";
  const button =
    "inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-4 text-sm font-medium";
  return (
    <aside aria-label="iPhone voice controls" className="phone-voice">
      {voice.phase === "error" ? (
        <div className="phone-capture">
          <span role="alert">{voice.error ?? "Voice unavailable."}</span>
          <button className={button} onClick={() => runtime.controller.abort()}>
            Dismiss
          </button>
        </div>
      ) : recording || busy ? (
        <div className="phone-capture">
          <SpeechRing phase={voice.phase} level={voice.level} size={26} />
          <span role="status" className="text-sm">
            {recording ? (
              <SpeechGlow level={voice.level}>Listening…</SpeechGlow>
            ) : (
              pillModel(voice).word + "…"
            )}
            {recording && (
              <meter
                className="sr-only"
                aria-label="Input level"
                min={0}
                max={1}
                value={voice.level}
              />
            )}
            {voice.mode === "command" && voice.caption && (
              <span className="line-clamp-2 break-words text-xs">{voice.caption}</span>
            )}
          </span>
          {recording && (
            <button
              className={button + " bg-primary text-primary-foreground"}
              onClick={() => runtime.controller.holdUp()}
            >
              <Square size={15} />
              Finish
            </button>
          )}
          <button
            className={button}
            aria-label={
              voice.phase === "speaking"
                ? "Stop speaking"
                : voice.delivery === "waiting"
                  ? "Stop waiting for voice reply"
                  : "Cancel voice input"
            }
            onClick={() => runtime.controller.abort()}
          >
            <X size={20} />
          </button>
        </div>
      ) : (
        <>
          <button
            className="phone-mic"
            aria-expanded={expanded}
            aria-haspopup="dialog"
            onClick={() => setExpanded(true)}
          >
            <Mic aria-hidden />
            {confirming ? "Awaiting confirmation" : "Voice"}
          </button>
          <Sheet open={expanded} onOpenChange={setExpanded}>
            <SheetPopup data-voice-sheet="" side="bottom" className="phone-sheet">
              <SheetTitle>Voice controls</SheetTitle>
              {isPhoneGateway()&&<a className={button} href="/__orbit/supervise">Team activity and handoff</a>}
              {!offline && <WorkerContextCard />}
              {confirming && (
                <button type="button" className={button} onClick={cancelPendingConfirmation}>
                  Cancel pending voice approval
                </button>
              )}
              <p className="text-sm text-muted-foreground">
                {destination
                  ? "Audio goes to " + destination + "."
                  : "Set up transcription in Voice settings."}{" "}
                Tap Finish when done.
              </p>
              {offline && (
                <p role="status">
                  {networkDown ? "Offline." : "Waiting for Orbit to reconnect."} Check the current
                  target before speaking.
                </p>
              )}
              <details className="text-sm">
                <summary>Action timings on this device</summary>
                <TimingRows />
              </details>
              {enabled && (
                <details className="max-h-44 overflow-y-auto text-sm">
                  <summary>Commands on this screen · {examples.length}</summary>
                  {examples.map((phrase) => (
                    <p key={phrase} className="border-b py-2">
                      {phrase}
                    </p>
                  ))}
                </details>
              )}
              {enabled ? (
                <button
                  disabled={offline}
                  aria-label="Command"
                  onClick={() => {
                    setExpanded(false);
                    runtime.controller.holdDown("command");
                  }}
                >
                  <AudioLines aria-hidden />
                  <span>
                    Command
                    <small className="block font-normal text-muted-foreground">
                      Try “Show processes” or “Show worker recovery”
                    </small>
                  </span>
                </button>
              ) : (
                <p>Commands are off in Voice settings.</p>
              )}
              <button
                disabled={offline}
                onClick={() => {
                  setExpanded(false);
                  runtime.controller.holdDown("talk");
                }}
              >
                <MessageSquare aria-hidden />
                Speak and send to chat
              </button>
            </SheetPopup>
          </Sheet>
        </>
      )}
    </aside>
  );
}
