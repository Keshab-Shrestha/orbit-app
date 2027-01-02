// Reveals streamed assistant text evenly, driven by requestAnimationFrame.
// The pure reveal rules live in `lib/smoothStreamedText.ts`.
// Rules: the full text is returned at once when the text never streamed or when the
// user prefers reduced motion; text that is left when the stream ends is still revealed; text present on mount is not animated; the loop sleeps
// when all arrived text is shown; no layout read; the frame is cancelled on unmount.

import { useEffect, useRef, useState } from "react";
import { createRevealState, stepReveal, type RevealState } from "../lib/smoothStreamedText";
import { useMediaQuery } from "./useMediaQuery";

export function useSmoothStreamedText(text: string, isStreaming: boolean): string {
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const canFrame = typeof requestAnimationFrame === "function";
  // Stays true after the stream ends, until the rest of the text is shown.
  const [isLive, setIsLive] = useState(isStreaming);
  if (isStreaming && !isLive) setIsLive(true);
  const animate = isLive && !reduceMotion && canFrame;

  const [count, setCount] = useState(text.length);
  const textRef = useRef(text);
  const stateRef = useRef<RevealState>(createRevealState(text.length));
  const emittedRef = useRef(text.length);
  const frameRef = useRef<number | null>(null);

  const isStreamingRef = useRef(isStreaming);

  useEffect(() => {
    isStreamingRef.current = isStreaming;
    const previous = textRef.current;
    const appendOnly = text.length >= previous.length && text.startsWith(previous);
    textRef.current = text;

    const cancel = () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    };
    const reset = () => {
      cancel();
      stateRef.current = createRevealState(text.length);
      emittedRef.current = text.length;
      setCount(text.length);
    };
    if (!animate || !appendOnly) {
      reset();
      if (!isStreaming) setIsLive(false);
      return;
    }

    const tick = (now: number) => {
      frameRef.current = null;
      const step = stepReveal(stateRef.current, now, textRef.current, emittedRef.current);
      if (step.emitCount !== null) {
        emittedRef.current = step.emitCount;
        setCount(step.emitCount);
      }
      if (!step.done) frameRef.current = requestAnimationFrame(tick);
      else if (!isStreamingRef.current) setIsLive(false);
    };
    if (frameRef.current === null && text.length > stateRef.current.shown) {
      frameRef.current = requestAnimationFrame(tick);
    }
    if (frameRef.current === null && !isStreaming) setIsLive(false);
    // A new delta only wakes the loop; a running loop keeps its own cancel on unmount.
  }, [animate, isStreaming, text]);

  useEffect(
    () => () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    },
    [],
  );

  if (!animate || count >= text.length) return text;
  return text.slice(0, count);
}
