import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";

import type { TaskState } from "../api";

const START_DISTANCE = 5;
/** A full-width card lifts as a compact one, so it does not hide the lanes. */
const MAX_LIFTED_WIDTH = 320;
const MAX_GRAB_Y = 32;

export interface DragState {
  readonly taskId: string;
  readonly from: TaskState;
  readonly title: string;
  /** Where the lifted card sits. It keeps the point where the pointer took hold. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  /** The lane under the pointer, or null. */
  readonly over: TaskState | null;
}

export interface CardDrag {
  readonly drag: DragState | null;
  /** Put on a card. A press on a button or link inside the card does not start a drag. */
  readonly onPointerDown: (
    event: PointerEvent<HTMLElement>,
    task: { readonly id: string; readonly state: TaskState; readonly title: string },
  ) => void;
  /** True once, right after a drag ended: the click that follows must be ignored. */
  readonly consumeDragClick: () => boolean;
}

function laneAt(x: number, y: number): TaskState | null {
  const found = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-lane]");
  return (found?.dataset.lane as TaskState | undefined) ?? null;
}

/**
 * Drag a card with the pointer. `onDrop` runs on release over another lane.
 * The hook does not decide what is legal: the lanes show it and `onDrop` checks it.
 */
export function useCardDrag(
  onDrop: (taskId: string, from: TaskState, to: TaskState) => void,
): CardDrag {
  const [drag, setDrag] = useState<DragState | null>(null);
  const cleanup = useRef<(() => void) | null>(null);
  const justDragged = useRef(false);
  const dropRef = useRef(onDrop);
  useEffect(() => {
    dropRef.current = onDrop;
  }, [onDrop]);
  useEffect(() => () => cleanup.current?.(), []);

  const onPointerDown: CardDrag["onPointerDown"] = useCallback((event, task) => {
    if (
      event.button !== 0 ||
      (event.target as HTMLElement).closest("button, a, input, select, textarea")
    ) {
      return;
    }
    const startX = event.clientX;
    const startY = event.clientY;
    const card = event.currentTarget.getBoundingClientRect();
    const width = Math.min(card.width, MAX_LIFTED_WIDTH);
    const grabX = Math.min(startX - card.left, width);
    const grabY = Math.min(startY - card.top, MAX_GRAB_Y);
    let active = false;
    let over: TaskState | null = null;

    const move = (e: globalThis.PointerEvent) => {
      if (!active && Math.hypot(e.clientX - startX, e.clientY - startY) < START_DISTANCE) return;
      active = true;
      over = laneAt(e.clientX, e.clientY);
      setDrag({
        taskId: task.id,
        from: task.state,
        title: task.title,
        x: e.clientX - grabX,
        y: e.clientY - grabY,
        width,
        over,
      });
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      cleanup.current = null;
    };
    const up = () => {
      stop();
      setDrag(null);
      if (!active) return;
      justDragged.current = true;
      setTimeout(() => (justDragged.current = false), 0);
      if (over !== null && over !== task.state) dropRef.current(task.id, task.state, over);
    };
    const cancel = () => {
      stop();
      setDrag(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    cleanup.current = stop;
  }, []);

  const consumeDragClick = useCallback(() => justDragged.current, []);
  return { drag, onPointerDown, consumeDragClick };
}
