// One chord row: the saved keys, a Record button, a mode selector, preset chips and the messages of the recorder (ADR-039, ADR-041).
// The state machine is `chordRecorderState.ts`. This file wires it to the native bridge or to browser key events.
import { useEffect, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { CAPTURE_MODES, captureStart, captureStep, capsOfState, type CaptureEvent, type CaptureMode, type CaptureState } from "./chordCapture";
import { beginChordCapture } from "./chordCaptureGuard";
import { macClash } from "./chordClashes";
import {
  RECORDER_IDLE,
  isRecorderActive,
  recorderAnnouncement,
  recorderStep,
  type RecorderContext,
  type RecorderEvent,
  type RecorderState,
} from "./chordRecorderState";
import {
  ACCESSIBILITY_LINE,
  CHORD_PRESETS,
  FN_HINT,
  canonicalChord,
  chordLabel,
  chordsConflict,
  parseChord,
  tapExplanation,
  typingWarning,
} from "./chords";
import { ChordCaps, KeyCaps, TapCounter } from "./KeyCaps";
import type { CaptureHandlers, CaptureResult } from "./nativeBridge";

/** Records in the native helper. Present only while the helper is attached. */
export interface NativeRecorder {
  readonly start: (handlers: CaptureHandlers, mode: CaptureMode) => Promise<CaptureResult>;
  readonly cancel: () => void;
}

export interface ChordRecorderFieldProps {
  /** The row name: "Talk" or "Dictate". */
  readonly name: string;
  readonly value: string;
  readonly defaultChord: string;
  readonly other: string;
  readonly otherName: string;
  readonly native: NativeRecorder | null;
  /** True while the bridge has no answer yet. A click then waits for the answer instead of using browser keys. */
  readonly linkPending: boolean;
  /** True when the helper is attached but cannot hear keys. Record is off then. */
  readonly inputMonitoringMissing: boolean;
  /** False when the helper is listen-only: the keys of a chord also type. Null when unknown or no helper. */
  readonly swallow: boolean | null;
  readonly onChange: (chord: string) => void;
  /** Give `chord` to this row and this row's old value to the other row. */
  readonly onSwap: (chord: string) => void;
  /** Asks the helper for the system permission prompts (opens System Settings). */
  readonly onRequestPermissions: () => void;
}

type Path = "native" | "browser";

const MODE_LABEL: Readonly<Record<CaptureMode, string>> = { hold: "Hold keys", tap: "Tap a key", auto: "Auto" };
const LISTENING_WORDS: Readonly<Record<CaptureMode, string>> = {
  auto: "Press and hold your keys",
  hold: "Press and hold your keys",
  tap: "Tap one key 2 to 6 times",
};
const LISTENING_HINT: Readonly<Record<CaptureMode, string>> = {
  auto: "Hold up to 4 keys, then let go. Or tap one key 2 to 6 times. Esc cancels.",
  hold: "Hold up to 4 keys together, then let go. Esc cancels.",
  tap: "Tap one key 2 to 6 times, then wait. Esc cancels.",
};
const BROWSER_HINT = "Fn cannot be seen in a plain browser tab. Use the Orbit app to record Fn, or pick the Fn chip.";
const TICK_MS = 50;
const BROWSER_TIMEOUT_MS = 15_000;

export function ChordRecorderField(props: ChordRecorderFieldProps) {
  const [state, setState] = useState<RecorderState>(RECORDER_IDLE);
  const stateRef = useRef<RecorderState>(RECORDER_IDLE);
  const [path, setPathState] = useState<Path>("native");
  const pathRef = useRef<Path>("native");
  const setPath = (next: Path) => {
    pathRef.current = next;
    setPathState(next);
  };
  // Callbacks from the bridge outlive a render: they read the newest props from here.
  const latest = useRef(props);
  // After each render, before the effects below (they run in order). Not in render: the React Compiler forbids that.
  useEffect(() => {
    latest.current = props;
  });
  const run = useRef(0);
  const waiting = useRef(false);
  const browser = useRef<CaptureState>(captureStart());
  const active = isRecorderActive(state);
  const value = canonicalChord(props.value);
  const canRecord = !(props.native && props.inputMonitoringMissing);

  const ctx = (): RecorderContext => ({
    current: latest.current.value,
    other: latest.current.other,
    otherName: latest.current.otherName,
  });

  // `send` is `dispatch`. It is a parameter because `dispatch` restarts the native recorder and `startNative` sends to `dispatch`:
  // two consts that need each other cannot both come first (the React Compiler does not support a hoisted function).
  const startNative = (native: NativeRecorder, send: (event: RecorderEvent) => void) => {
    run.current += 1;
    const id = run.current;
    const live = (event: RecorderEvent) => id === run.current && send(event);
    void native
      .start(
        {
          onReady: () => live({ type: "ready" }),
          onPressed: (keys) => live({ type: "pressed", keys }),
          onTap: (count, token) => live({ type: "tap", count, token }),
          onNotice: (code) => live({ type: "notice", code }),
        },
        stateRef.current.mode,
      )
      .then((result) => {
        if (id !== run.current) return;
        if (result.kind === "captured") send({ type: "captured", chord: result.chord, ctx: ctx() });
        else if (result.kind === "cancelled") send({ type: "helperCancelled" });
        else if (result.kind === "refused") send({ type: "singleTap" });
        else if (result.kind === "timeout") send({ type: "timeout" });
        else send({ type: "failed", code: result.code });
      });
  };
  const stopRun = () => {
    run.current += 1;
    waiting.current = false;
    latest.current.native?.cancel();
  };

  const dispatch = (event: RecorderEvent) => {
    const step = recorderStep(stateRef.current, event);
    stateRef.current = step.state;
    setState(step.state);
    const effect = step.effect;
    if (!effect) return;
    if (effect.kind === "save" || effect.kind === "restore") latest.current.onChange(effect.chord);
    else if (effect.kind === "cancel") stopRun();
    else if (effect.kind === "restart") {
      // After a refusal or a mode change: listen again, in the mode of the state.
      browser.current = captureStart(stateRef.current.mode);
      if (pathRef.current === "native" && latest.current.native) startNative(latest.current.native, dispatch);
    }
  };

  const begin = () => {
    browser.current = captureStart(stateRef.current.mode);
    if (props.native) {
      setPath("native");
      dispatch({ type: "start", native: true });
      startNative(props.native, dispatch);
    } else if (props.linkPending) {
      // The first click must not fall back to browser keys while the helper link is still being made.
      waiting.current = true;
      dispatch({ type: "start", native: true });
    } else {
      setPath("browser");
      dispatch({ type: "start", native: false });
    }
  };

  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- a click that waited for the helper link continues once the link answers
  useEffect(() => {
    if (!waiting.current) return;
    if (props.native) {
      waiting.current = false;
      setPath("native");
      startNative(props.native, dispatch);
    } else if (!props.linkPending) {
      waiting.current = false;
      setPath("browser");
      dispatch({ type: "ready" });
    }
  }, [props.native, props.linkPending]);

  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- while keys are heard, app shortcuts must not run
  useEffect(() => {
    if (!active) return;
    return beginChordCapture();
  }, [active]);

  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- the browser path reads key events from the window while it listens
  useEffect(() => {
    if (!active || path !== "browser") return;
    const feed = (event: CaptureEvent) => {
      const step = captureStep(browser.current, event);
      browser.current = step.state;
      const outcome = step.outcome;
      if (step.notice) dispatch({ type: "notice", code: step.notice });
      if (outcome?.kind === "captured") return dispatch({ type: "captured", chord: outcome.chord, ctx: ctx() });
      if (outcome?.kind === "cancelled") return dispatch({ type: "cancel" });
      if (outcome?.kind === "rejected") return dispatch({ type: "rejected", reason: outcome.reason });
      if (outcome?.kind === "singleTap") return dispatch({ type: "singleTap" });
      if (event.type !== "tick") dispatch({ type: "pressed", keys: capsOfState(step.state) });
      if (step.tap) dispatch({ type: "tap", count: step.tap.count, token: step.tap.token });
    };
    const onDown = (event: KeyboardEvent) => feed({ type: "down", code: event.code, at: performance.now() });
    const onUp = (event: KeyboardEvent) => feed({ type: "up", code: event.code, at: performance.now() });
    const onBlur = () => dispatch({ type: "cancel" });
    const ticker = window.setInterval(() => feed({ type: "tick", at: performance.now() }), TICK_MS);
    const timer = window.setTimeout(() => dispatch({ type: "timeout" }), BROWSER_TIMEOUT_MS);
    window.addEventListener("keydown", onDown, true);
    window.addEventListener("keyup", onUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.clearInterval(ticker);
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onDown, true);
      window.removeEventListener("keyup", onUp, true);
      window.removeEventListener("blur", onBlur);
    };
    // The handlers read the latest props through this render's closure; re-subscribing when the listening starts is enough.
  }, [active, path, props.value, props.other]);

  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- ends a native capture when the field goes away
  useEffect(
    () => () => {
      if (isRecorderActive(stateRef.current)) stopRun();
    },
    [],
  );

  const shown = state.phase === "captured" || state.phase === "saved" ? (state.chord ?? value) : value;
  const parsedShown = parseChord(shown);
  const quiet = state.phase === "idle" || state.phase === "captured" || state.phase === "saved";
  const typing = quiet && parsedShown.ok ? typingWarning(parsedShown.chord, props.native ? props.swallow : null) : null;
  const tapLine = quiet && parsedShown.ok ? tapExplanation(parsedShown.chord) : null;
  const clash = macClash(value);
  const usesFn = parsedShown.ok && parsedShown.chord.tokens.some((token) => token.name === "fn");
  const preset = CHORD_PRESETS.find((item) => item.chord === value);
  const mode = state.mode;

  return (
    <div className="flex min-w-0 flex-col gap-2" data-recorder-phase={state.phase}>
      <div className="flex flex-wrap items-center gap-2">
        <div
          className="flex min-h-7 min-w-0 flex-wrap items-center gap-1 rounded-md border bg-card px-2 py-0.5 text-sm"
          aria-label={`${props.name} chord`}
        >
          {state.phase === "arming" ? (
            <span className="text-muted-foreground">Starting...</span>
          ) : state.phase === "listening" || state.phase === "refused" ? (
            <span className="text-muted-foreground">{LISTENING_WORDS[mode]}</span>
          ) : state.phase === "holding" ? (
            <KeyCaps keys={state.keys} lit />
          ) : state.phase === "tapping" && state.tap ? (
            <TapCounter token={state.tap.token} count={state.tap.count} />
          ) : state.phase === "captured" || state.phase === "saved" ? (
            <ChordCaps chord={state.chord ?? value} />
          ) : (
            <ChordCaps chord={value} />
          )}
        </div>
        <Button
          size="sm"
          variant={active ? "secondary" : "outline"}
          aria-pressed={active}
          aria-label={active ? `Cancel recording ${props.name} chord` : `Record ${props.name} chord`}
          disabled={!active && !canRecord}
          onClick={() => (active ? dispatch({ type: "cancel" }) : begin())}
        >
          {active ? "Cancel" : "Record"}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={active || value === canonicalChord(props.defaultChord)}
          aria-label={`Reset ${props.name} chord to default`}
          onClick={() => dispatch({ type: "captured", chord: props.defaultChord, ctx: ctx() })}
        >
          Reset
        </Button>
      </div>

      <div role="group" aria-label={`${props.name} recording mode`} className="flex flex-wrap items-center gap-1.5">
        {CAPTURE_MODES.map((item) => (
          <Button
            key={item}
            size="xs"
            variant={mode === item ? "secondary" : "outline"}
            aria-pressed={mode === item}
            onClick={() => dispatch({ type: "setMode", mode: item })}
          >
            {MODE_LABEL[item]}
          </Button>
        ))}
      </div>

      <div role="group" aria-label={`${props.name} presets`} className="flex flex-wrap gap-1.5">
        {CHORD_PRESETS.map((item) => {
          const taken = chordsConflict(item.chord, props.other);
          const chip = (
            <Button
              key={item.chord}
              size="xs"
              variant={preset?.chord === item.chord ? "secondary" : "outline"}
              aria-pressed={preset?.chord === item.chord}
              disabled={taken || active}
              onClick={() => dispatch({ type: "captured", chord: item.chord, ctx: ctx() })}
            >
              {item.label}
            </Button>
          );
          return taken ? (
            <Tooltip key={item.chord}>
              <TooltipTrigger render={<span tabIndex={0} className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring" />}>
                {chip}
              </TooltipTrigger>
              <TooltipPopup side="top">used by {props.otherName}</TooltipPopup>
            </Tooltip>
          ) : (
            chip
          );
        })}
      </div>

      {!canRecord ? (
        <p className="text-muted-foreground text-xs">Record needs Input Monitoring. Allow it above first.</p>
      ) : null}
      {state.phase === "listening" || state.phase === "refused" || state.phase === "holding" || state.phase === "tapping" ? (
        <p className="text-muted-foreground text-xs">
          {LISTENING_HINT[mode]}
          {path === "browser" ? ` ${BROWSER_HINT}` : ""}
        </p>
      ) : null}
      {state.notice ? (
        <p role="status" className="text-muted-foreground text-xs">
          {state.notice}
        </p>
      ) : null}
      {state.message ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-destructive-foreground text-xs">
          <span>{state.message}</span>
          {state.swap ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                const chord = state.swap!;
                stopRun();
                latest.current.onSwap(chord);
                dispatch({ type: "swapped", chord });
              }}
            >
              Swap with {props.otherName}
            </Button>
          ) : null}
        </div>
      ) : null}
      {state.phase === "captured" ? (
        <div role="alert" className="flex flex-col gap-1.5 text-warning-foreground text-xs">
          {state.warnings.map((warning) => (
            <span key={warning}>{warning}</span>
          ))}
          <span className="flex flex-wrap gap-1.5">
            <Button size="xs" variant="outline" onClick={() => dispatch({ type: "useAnyway" })}>
              Use anyway
            </Button>
            <Button size="xs" variant="ghost" onClick={() => dispatch({ type: "cancel" })}>
              Cancel
            </Button>
          </span>
        </div>
      ) : null}
      {state.phase === "saved" ? (
        <p className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
          <span>Saved: {chordLabel(state.chord ?? value)}.</span>
          {state.previous !== null ? (
            <Button size="xs" variant="ghost" onClick={() => dispatch({ type: "undo" })}>
              Undo
            </Button>
          ) : null}
        </p>
      ) : null}
      {tapLine ? <span className="max-w-prose text-muted-foreground text-xs">{tapLine}</span> : null}
      {typing ? (
        <span className="flex max-w-prose flex-wrap items-center gap-x-2 gap-y-1 text-warning-foreground text-xs">
          <span>{typing.text}</span>
          {typing.needsAccessibility ? (
            <>
              <span>{ACCESSIBILITY_LINE}</span>
              <Button size="xs" variant="outline" onClick={props.onRequestPermissions}>
                Allow in System Settings
              </Button>
            </>
          ) : null}
        </span>
      ) : null}
      {state.phase === "idle" && clash ? (
        <span role="status" className="text-warning-foreground text-xs">
          {clash}
        </span>
      ) : null}
      {usesFn && quiet ? <span className="max-w-prose text-muted-foreground text-xs">{FN_HINT}</span> : null}
      <span className="sr-only" role="status" aria-live="polite">
        {recorderAnnouncement(state, props.name)}
      </span>
    </div>
  );
}
