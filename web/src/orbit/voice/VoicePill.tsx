import {WorkerContextCard,useWorkerContext} from "./workerContext";
import { cancelPendingConfirmation, usePendingDecision } from "./confirmation";
import { SpeechRing } from "../../motion/OrbitMotion";
import { useCommandHistory, clearCommandHistory } from "./commandHistory";
import { shortcutSpeech } from "./shortcutActions";
import { useCommandExamples } from "./voiceActions";
import { spokenText } from "./spokenText";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { useCommandsEnabled } from "./commandPreferences";
import { Modal } from "../helpers/Modal";
import { useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import "../orbit.css";
import { StatusDot } from "../ui/StatusDot";
import { pillModel } from "./pillModel";
import { INITIAL_VOICE_STATE, type VoiceState } from "./voiceLoop";
import { useVoiceRuntime, useVoiceState } from "./voiceRuntime";

/** The pill as markup. `VoicePill` below supplies the state. */
export function VoicePillView({
  state,
  onCancel,
  onExpand,
}: {
  readonly onExpand?: () => void;
  readonly state: VoiceState;
  readonly onCancel?: () => void;
}) {
  const model = pillModel(state);
  const worker=useWorkerContext();
  const stopLabel =
    state.phase === "speaking"
      ? "Stop speaking"
      : state.delivery
        ? "Stop waiting"
        : state.phase === "listening"
          ? "Cancel input"
          : "Cancel voice";
  return (
    <div
      className="pointer-events-none voice-pill-host fixed inset-x-0 z-[60] flex justify-center px-4"
      data-testid="voice-pill-host"
    >
      {/* The live region exists while idle, so the first word is announced. */}
      <div role="status" aria-live="polite" className="contents">
        {model.visible ? (
          <div
            data-phase={state.phase}
            className={cn(
              "pointer-events-auto flex max-w-[min(32rem,100%)] items-center gap-3 rounded-full border px-5 py-2.5 shadow-xl",
              "border-[var(--orbit-border)] bg-[color-mix(in_srgb,var(--orbit-surface-2)_86%,transparent)] backdrop-blur-xl text-[var(--orbit-fg)]",
              "motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2",
            )}
          >
            <StatusDot
              tone={model.tone}
              label={model.word}
              className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg)]"
            />
            {["listening", "speaking", "transcribing", "thinking"].includes(state.phase) && (
              <SpeechRing phase={state.phase} level={state.level} />
            )}
            {state.phase === "listening" && (
              <span aria-hidden className="flex h-6 items-center gap-0.5">
                {model.bars.map((bar, i) => (
                  <span
                    key={i}
                    className="w-0.5 rounded-full bg-current motion-reduce:h-2!"
                    style={{ height: bar * 100 + "%" }}
                  />
                ))}
              </span>
            )}
            {worker&&state.mode==="command" ? <span className="min-w-0 truncate text-xs">{worker.name} · {worker.status}</span> : model.hint ? (
              <span className="min-w-0 truncate text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
                {model.hint}
              </span>
            ) : null}
            {onExpand && (
              <button type="button" className="text-xs underline" onClick={onExpand}>
                Expand
              </button>
            )}
            {onCancel ? (
              <button
                type="button"
                onClick={onCancel}
                className="rounded border border-[var(--orbit-border)] px-2 py-0.5 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)] hover:text-[var(--orbit-fg)] focus-visible:outline-2 focus-visible:outline-[var(--orbit-accent)]"
                aria-label={stopLabel}
              >
                {stopLabel}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ShortcutHistory() {
  const entries = useCommandHistory();
  if (!entries.length) return null;
  return (
    <details className="w-full text-left text-sm">
      <summary className="cursor-pointer font-medium">Recent shortcuts · {entries.length}</summary>
      <p className="my-2 text-xs text-muted-foreground">
        A response can include a refusal or preview. Check the target for completion.
      </p>
      <ol className="max-h-36 overflow-auto">
        {entries.map((row) => (
          <li key={row.id} className="flex flex-wrap gap-2 border-b py-1">
            <time className="text-xs tabular-nums">{new Date(row.at).toLocaleTimeString()}</time>
            <span className="flex-1">{shortcutSpeech[row.action][0]}</span>
            <span>{row.status}</span>
          </li>
        ))}
      </ol>
      <button type="button" className="mt-2 underline" onClick={clearCommandHistory}>
        Clear shortcut history
      </button>
    </details>
  );
}

function CommandExamples() {
  const examples = useCommandExamples();
  const [filter, setFilter] = useState("");
  const visible = examples
    .map(spokenText)
    .filter((item) => item.toLowerCase().includes(filter.trim().toLowerCase()));
  return (
    <details className="w-full text-left text-sm">
      <summary className="cursor-pointer font-medium">
        Available commands · {examples.length}
      </summary>
      <input
        type="search"
        aria-label="Find a voice command"
        placeholder="Search commands"
        className="my-2 w-full rounded-md border bg-background p-2"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
      <ul className="max-h-44 overflow-auto">
        {visible.map((item, index) => (
          <li className="border-b py-1.5 [overflow-wrap:anywhere]" key={index}>
            {item}
          </li>
        ))}
      </ul>
      {!visible.length && <p>No matching command here.</p>}
    </details>
  );
}

/** Floating pill at the bottom center. Shown only while the loop is not idle. */
export function VoicePill() {
  const confirming = usePendingDecision();
  const runtime = useVoiceRuntime();
  const commands = useCommandsEnabled();
  const { voiceSpeakAnswers } = useClientSettings();
  const state = useVoiceState();
  const active = state.phase !== "idle";
  const [expanded, setExpanded] = useState(false);
  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- Escape cancels the turn while the pill is shown
  useEffect(() => {
    if (!active || !runtime) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      runtime.controller.holdCancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, runtime]);
  if (expanded && runtime) {
    const close = () => {
      runtime.controller.abort();
      setExpanded(false);
    };
    return (
      <Modal title="Orbit voice" onClose={close}>
        <div
          data-orbit-voice-controls=""
          className="flex flex-col items-center gap-5 px-5 py-8 text-center"
        >
          <SpeechRing phase={state.phase} level={state.level} size={144} />
          {state.mode==="command"&&<WorkerContextCard/>}
          <strong role="status">
            {pillModel(state).word} ·{" "}
            {state.mode === "talk" ? "Talk" : state.mode === "dictate" ? "Dictation" : "Commands"}
          </strong>
          <p className="max-h-52 overflow-auto whitespace-pre-wrap text-base leading-relaxed [overflow-wrap:anywhere]">
            {state.error ?? state.caption ?? (active ? "…" : "Try “What needs me?”")}
          </p>
          <div className="flex flex-wrap justify-center gap-4">
            {state.phase === "listening" && state.mode === "command" && (
              <button
                type="button"
                onClick={() => {
                  setExpanded(false);
                  runtime.controller.holdUp();
                }}
              >
                Finish command
              </button>
            )}
            {active && (
              <button type="button" onClick={() => runtime.controller.abort()}>
                Interrupt
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (voiceSpeakAnswers) {
                  runtime.controller.abort();
                  runtime.stopNarration();
                }
                void updateClientSettings({ voiceSpeakAnswers: !voiceSpeakAnswers });
              }}
            >
              {voiceSpeakAnswers ? "Mute replies" : "Unmute replies"}
            </button>
            <button type="button" onClick={close}>
              Exit voice
            </button>
          </div>
          {commands && (
            <>
              <CommandExamples />
              <ShortcutHistory />
            </>
          )}
        </div>
      </Modal>
    );
  }
  if (!active)
    return confirming ? (
      <div
        role="status"
        className="voice-pill-host fixed inset-x-0 z-50 mx-auto flex w-fit items-center gap-3 rounded-full border bg-background px-3 py-1 text-xs shadow-lg"
      >
        Awaiting voice confirmation
        <button
          type="button"
          className="rounded-full border px-2 py-1"
          onClick={cancelPendingConfirmation}
        >
          Cancel
        </button>
      </div>
    ) : null;
  return (
    <VoicePillView
      onExpand={() => setExpanded(true)}
      state={state ?? INITIAL_VOICE_STATE}
      onCancel={() => runtime?.controller.holdCancel()}
    />
  );
}
