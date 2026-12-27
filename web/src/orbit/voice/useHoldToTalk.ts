import { useRef, type PointerEvent, type MouseEvent } from "react";

import { useVoiceRuntime } from "./voiceRuntime";

/** A press longer than this is a hold (talk mode). A shorter one stays a click (dictate). */
export const HOLD_TO_TALK_MS = 350;

export interface HoldHandlers {
  readonly onPointerDown: (event: PointerEvent) => void;
  readonly onPointerUp: () => void;
  readonly onPointerCancel: () => void;
  readonly onClickCapture: (event: MouseEvent) => void;
}

/** Pointer handlers for a mic button: hold = talk mode, click = whatever the button already does. */
export function useHoldToTalk(): HoldHandlers | null {
  const runtime = useVoiceRuntime();
  const state = useRef<{ timer: ReturnType<typeof setTimeout> | undefined; held: boolean; suppressClick: boolean }>({
    timer: undefined,
    held: false,
    suppressClick: false,
  });
  if (!runtime) return null;
  const { controller } = runtime;
  const end = (cancel: boolean) => {
    const current = state.current;
    clearTimeout(current.timer);
    current.timer = undefined;
    if (!current.held) return;
    current.held = false;
    if (cancel) controller.holdCancel();
    else controller.holdUp();
  };
  return {
    onPointerDown: (event) => {
      if (event.button !== 0) return;
      state.current.suppressClick = false;
      // Keep the release even when the pointer slides off the button.
      (event.currentTarget as Element | null)?.setPointerCapture?.(event.pointerId);
      clearTimeout(state.current.timer);
      state.current.timer = setTimeout(() => {
        state.current.held = true;
        state.current.suppressClick = true;
        controller.holdDown("talk");
      }, HOLD_TO_TALK_MS);
    },
    onPointerUp: () => end(false),
    onPointerCancel: () => end(true),
    onClickCapture: (event) => {
      if (!state.current.suppressClick) return;
      state.current.suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
