import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";

import type { Agent, Id } from "../api";
import { screenToWorld } from "../automations/geometry";
import type { Viewport } from "../automations/useViewport";
import { dropPatch, targetAt, type DropTarget, type OrgMovePatch } from "./orgDrop";
import type { OrgLayout } from "./orgLayout";

const START_DISTANCE = 4;

export interface OrgDragState {
  readonly agentId: Id;
  /** Pointer in screen space, for the ghost. */
  readonly x: number;
  readonly y: number;
  readonly over: DropTarget;
  readonly valid: boolean;
}

export interface OrgDragInput {
  readonly agents: ReadonlyArray<Agent>;
  readonly layout: OrgLayout;
  readonly viewport: Viewport;
  readonly onMove: (agentId: Id, patch: OrgMovePatch) => void;
}

/**
 * Drag an agent card onto a card, the CEO slot, a department box or a band. `dropPatch` says what the drop saves.
 * The card stops the pointerdown, so the canvas does not pan; a move under START_DISTANCE stays a click.
 */
export function useOrgDrag(input: OrgDragInput) {
  const [drag, setDrag] = useState<OrgDragState | null>(null);
  const latest = useRef(input);
  useEffect(() => {
    latest.current = input;
  });
  const cleanup = useRef<(() => void) | null>(null);
  const justDragged = useRef(false);
  useEffect(() => () => cleanup.current?.(), []);

  const onPointerDown = useCallback((event: PointerEvent<HTMLElement>, agentId: Id) => {
    if (event.button !== 0) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let active = false;
    let target: DropTarget = null;
    let valid = false;
    let patch: OrgMovePatch | null = null;

    const hit = (clientX: number, clientY: number): DropTarget => {
      const { viewport, layout } = latest.current;
      const rect = viewport.ref.current?.getBoundingClientRect();
      if (!rect) return null;
      const world = screenToWorld(viewport.transform, { x: clientX - rect.left, y: clientY - rect.top });
      return targetAt(world, layout);
    };
    const move = (e: globalThis.PointerEvent) => {
      if (!active && Math.hypot(e.clientX - startX, e.clientY - startY) < START_DISTANCE) return;
      active = true;
      target = hit(e.clientX, e.clientY);
      patch = dropPatch(latest.current.agents, agentId, target);
      valid = patch !== null;
      setDrag({ agentId, x: e.clientX, y: e.clientY, over: target, valid });
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      cleanup.current = null;
      setDrag(null);
    };
    const up = () => {
      stop();
      if (!active) return;
      justDragged.current = true;
      setTimeout(() => (justDragged.current = false), 0);
      if (patch !== null) {
        latest.current.viewport.holdFit();
        latest.current.onMove(agentId, patch);
      }
    };
    const cancel = () => {
      stop();
      if (active) {
        justDragged.current = true;
        setTimeout(() => (justDragged.current = false), 0);
      }
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        cancel();
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
    cleanup.current = stop;
  }, []);

  const consumeDragClick = useCallback(() => justDragged.current, []);
  return { drag, onPointerDown, consumeDragClick };
}
