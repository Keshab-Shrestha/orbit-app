import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

import {
  distance,
  fitTransform,
  midpoint,
  panBy,
  resetZoom,
  revealDelta,
  wheelZoomFactor,
  zoomAt,
  type Point,
  type Rect,
  type Size,
  type Transform,
} from "./geometry";

const BUTTON_ZOOM_STEP = 1.25;
const HOLD_FIT_MS = 3000;
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export interface Viewport {
  readonly ref: React.RefObject<HTMLDivElement | null>;
  readonly transform: Transform;
  readonly size: Size;
  readonly fit: () => void;
  /** Skip the one fit that the next `fitKey` change would do (the owner's own edit). Expires after a short time. */
  readonly holdFit: () => void;
  readonly zoomIn: () => void;
  readonly zoomOut: () => void;
  readonly zoomReset: () => void;
  /** Pans the least that brings a world rectangle into view. */
  readonly reveal: (rect: Rect) => void;
  /** Pointer handlers for the background: drag to pan, two fingers to pinch. */
  readonly background: {
    readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
    readonly onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
    readonly onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
    readonly onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
  };
}

export function useCanvasSize() {
  const ref = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  useIsoLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return {ref,size};
}

/**
 * Pan and zoom state of the canvas. Fits `bounds` when `fitKey` changes (and once the view has a size).
 * Wheel pans; ctrl or cmd with the wheel (or a trackpad pinch) zooms at the pointer.
 */
export function useViewport(fitKey: string, bounds: Rect): Viewport {
  const canvas = useCanvasSize();
  return useSizedViewport(canvas, fitKey, bounds);
}

export function useSizedViewport(
  {ref,size}: ReturnType<typeof useCanvasSize>,
  fitKey: string,
  bounds: Rect,
  fitToView = fitTransform,
): Viewport {
  const [transform, setTransform] = useState<Transform>({ x: 0, y: 0, k: 1 });
  const boundsRef = useRef(bounds);
  const sizeRef = useRef(size);
  // Written after each render, before the fit effect below reads them (effects run in order). Not in render: the React Compiler forbids that.
  useIsoLayoutEffect(() => {
    boundsRef.current = bounds;
    sizeRef.current = size;
  });
  const holdingFit = useRef(false);
  const pointers = useRef(new Map<number, Point>());

  const fit = useCallback(() => setTransform(fitToView(boundsRef.current, sizeRef.current)), [fitToView]);
  const zoomAtCentre = useCallback((factor: number) => {
    const { width, height } = sizeRef.current;
    setTransform((t) => zoomAt(t, factor, width / 2, height / 2));
  }, []);

  const ready = size.width > 0 && size.height > 0;
  const lastFitKey = useRef(fitKey);
  useIsoLayoutEffect(() => {
    if (!ready) return;
    const changed = lastFitKey.current !== fitKey;
    lastFitKey.current = fitKey;
    if (changed && holdingFit.current) {
      holdingFit.current = false;
      return;
    }
    fit();
  }, [fitKey, ready, fit]);
  const holdFit = useCallback(() => {
    holdingFit.current = true;
    setTimeout(() => (holdingFit.current = false), HOLD_FIT_MS);
  }, []);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey) {
        const factor = wheelZoomFactor(event.deltaY);
        setTransform((t) => zoomAt(t, factor, event.clientX - rect.left, event.clientY - rect.top));
      } else {
        setTransform((t) => panBy(t, -event.deltaX, -event.deltaY));
      }
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [ref]);

  const background = useMemo<Viewport["background"]>(() => {
    const local = (event: ReactPointerEvent<HTMLDivElement>): Point => {
      const rect = event.currentTarget.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    };
    return {
      onPointerDown(event) {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pointers.current.set(event.pointerId, local(event));
      },
      onPointerMove(event) {
        const before = pointers.current.get(event.pointerId);
        if (!before) return;
        const now = local(event);
        const others = [...pointers.current.entries()].filter(([id]) => id !== event.pointerId);
        const other = others[0]?.[1];
        pointers.current.set(event.pointerId, now);
        if (other) {
          const factor = distance(now, other) / Math.max(1, distance(before, other));
          const mid = midpoint(now, other);
          const prevMid = midpoint(before, other);
          setTransform((t) => panBy(zoomAt(t, factor, mid.x, mid.y), mid.x - prevMid.x, mid.y - prevMid.y));
        } else {
          setTransform((t) => panBy(t, now.x - before.x, now.y - before.y));
        }
      },
      onPointerUp(event) {
        pointers.current.delete(event.pointerId);
      },
      onPointerCancel(event) {
        pointers.current.delete(event.pointerId);
      },
    };
  }, []);

  return {
    ref,
    transform,
    size,
    fit,
    holdFit,
    zoomIn: () => zoomAtCentre(BUTTON_ZOOM_STEP),
    zoomOut: () => zoomAtCentre(1 / BUTTON_ZOOM_STEP),
    zoomReset: () => setTransform((t) => resetZoom(t, sizeRef.current)),
    reveal: (rect) =>
      setTransform((t) => {
        const delta = revealDelta(rect, t, sizeRef.current);
        return delta.x === 0 && delta.y === 0 ? t : panBy(t, delta.x, delta.y);
      }),
    background,
  };
}
