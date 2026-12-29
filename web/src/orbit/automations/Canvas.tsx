import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";

import type { Workflow } from "../api";
import { CanvasSurface } from "./CanvasSurface";
import {
  ADD_SIZE,
  MAX_STEPS,
  TRIGGER_ID,
  addNodePosition,
  boundsOf,
  fitTransform,
  nodeRect,
  resolveLayout,
  type Point,
} from "./geometry";
import type { NodeHandlers, NodeRunState } from "./nodes";
import { useCanvasSize, useSizedViewport } from "./useViewport";
import { FlowAdd, FlowLinks, FlowStep, FlowTrigger } from "../../sky/FlowNodes";
import type { AgentLook } from "../../sky/teams";

const DRAG_START_PX = 4;
const NUDGE = 16;
const NUDGE_BIG = 64;

interface DragState {
  readonly id: string;
  readonly startX: number;
  readonly startY: number;
  readonly origin: Point;
  moved: boolean;
}

export interface CanvasProps {
  readonly workflow: Workflow;
  readonly agentName: (agentId: string) => string;
  readonly looks: ReadonlyMap<string, AgentLook>;
  /** False for a routine: nodes do not move and there is no "+". */
  readonly editable: boolean;
  readonly runStates: Readonly<Record<string, NodeRunState>>;
  readonly selectedNodeId: string | null;
  readonly onSelectNode: (id: string) => void;
  readonly onMoveNode: (id: string, position: Point) => Promise<void>;
  readonly onAddStep: () => void;
  /** Floating bar at the top left of the canvas. */
  readonly toolbar: ReactNode;
}

// The text stays readable at a smaller zoom, so a longer path fits.
const fitPath: typeof fitTransform = (bounds, view) => fitTransform(bounds, view, 48, 0.6);

/** An endless board: dotted grid, nodes you can drag, pan and zoom. */
export function Canvas(props: CanvasProps) {
  const { workflow, agentName, looks, editable, runStates, selectedNodeId, onSelectNode, onMoveNode, onAddStep, toolbar } = props;
  const ids = useMemo(() => [TRIGGER_ID, ...workflow.steps.map((step) => step.id)], [workflow.steps]);
  const saved = useMemo(() => resolveLayout(ids, workflow.layout), [ids, workflow.layout]);
  const [live, setLive] = useState<{ readonly id: string; readonly position: Point } | null>(null);
  const positions = live ? { ...saved, [live.id]: live.position } : saved;
  const canAdd = editable && workflow.steps.length < MAX_STEPS;
  const lastPosition = positions[ids[ids.length - 1] ?? TRIGGER_ID];
  const addPosition = canAdd && lastPosition ? addNodePosition(lastPosition) : null;

  const bounds = boundsOf([
    ...ids.map((id) => nodeRect(positions[id] ?? { x: 0, y: 0 })),
    ...(addPosition ? [{ ...addPosition, width: ADD_SIZE, height: ADD_SIZE }] : []),
  ]);
  const viewport = useSizedViewport(useCanvasSize(), `${workflow.id}:${workflow.steps.length}`, bounds, fitPath);
  const { size: viewSize, reveal } = viewport;
  const k = viewport.transform.k;
  const drag = useRef<DragState | null>(null);
  const selectedRect = selectedNodeId ? nodeRect(positions[selectedNodeId] ?? { x: 0, y: 0 }) : null;
  const rectRef = useRef(selectedRect);
  useEffect(() => {
    rectRef.current = selectedRect; // after render, before the reveal effect below reads it. Not in render: the React Compiler forbids that.
  });
  // Keep the selected node in view when a drawer opens and the canvas gets narrower.
  useEffect(() => {
    if (rectRef.current) reveal(rectRef.current);
  }, [selectedNodeId, viewSize.width, reveal]);

  const handlersFor = (id: string): NodeHandlers => ({
    onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
      if (event.button !== 0) return;
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {
        id,
        startX: event.clientX,
        startY: event.clientY,
        origin: positions[id] ?? { x: 0, y: 0 },
        moved: false,
      };
    },
    onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
      const state = drag.current;
      if (!state || state.id !== id) return;
      const dx = event.clientX - state.startX;
      const dy = event.clientY - state.startY;
      if (!state.moved && Math.hypot(dx, dy) < DRAG_START_PX) return;
      state.moved = true;
      if (!editable) return;
      setLive({ id, position: { x: Math.round(state.origin.x + dx / k), y: Math.round(state.origin.y + dy / k) } });
    },
    onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
      const state = drag.current;
      drag.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (!state || state.id !== id) return;
      if (!state.moved) {
        onSelectNode(id);
        return;
      }
      if (live && live.id === id) void onMoveNode(id, live.position).finally(() => setLive(null));
      else setLive(null);
    },
    onPointerCancel() {
      drag.current = null;
      setLive(null);
    },
    onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onSelectNode(id);
        return;
      }
      const step = event.shiftKey ? NUDGE_BIG : NUDGE;
      const delta: Record<string, Point> = {
        ArrowLeft: { x: -step, y: 0 },
        ArrowRight: { x: step, y: 0 },
        ArrowUp: { x: 0, y: -step },
        ArrowDown: { x: 0, y: step },
      };
      const move = delta[event.key];
      if (!move || !editable) return;
      event.preventDefault();
      const from = positions[id] ?? { x: 0, y: 0 };
      void onMoveNode(id, { x: from.x + move.x, y: from.y + move.y });
    },
  });

  return (
    <CanvasSurface viewport={viewport} testId="automation-canvas" layerTestId="automation-layer" toolbar={toolbar}>
      <FlowLinks ids={ids} steps={workflow.steps} positions={positions} addPosition={addPosition} runStates={runStates} />
      <FlowTrigger
        trigger={workflow.trigger}
        lastRunAt={workflow.lastRunAt}
        position={positions[TRIGGER_ID] ?? { x: 0, y: 0 }}
        selected={selectedNodeId === TRIGGER_ID}
        draggable={editable}
        handlers={handlersFor(TRIGGER_ID)}
      />
      {workflow.steps.map((step, index) => (
        <FlowStep
          key={step.id}
          number={index + 1}
          step={step}
          agentName={agentName(step.agentId)}
          look={looks.get(step.agentId)}
          position={positions[step.id] ?? { x: 0, y: 0 }}
          selected={selectedNodeId === step.id}
          draggable={editable}
          runState={runStates[step.id] ?? "waiting"}
          handlers={handlersFor(step.id)}
        />
      ))}
      {addPosition ? <FlowAdd first={workflow.steps.length === 0} position={addPosition} onAdd={onAddStep} /> : null}
    </CanvasSurface>
  );
}
