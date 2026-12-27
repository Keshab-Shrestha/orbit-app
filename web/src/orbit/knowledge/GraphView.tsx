import { Maximize, Minus, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { IconButton } from "../ui";
import type { GraphKind, GraphModel, GraphNode } from "./brainModel";
import { KIND_LABEL } from "./brainModel";
import {
  centerOn,
  degrees,
  fitView,
  neighbourIds,
  panBy,
  zoomAt,
  type Point,
  type Transform,
} from "./forceLayout";

const DRAG_THRESHOLD = 3;
const BASE_RADIUS = 5;

const FILL: Record<GraphKind, string> = {
  note: "var(--orbit-fg-2)",
  fact: "var(--orbit-live)",
  source: "var(--orbit-warn)",
  ghost: "none",
};

function Shape({ kind, r }: { readonly kind: GraphKind; readonly r: number }) {
  const common = { fill: FILL[kind], stroke: "var(--orbit-bg)", strokeWidth: 1.5, vectorEffect: "non-scaling-stroke" as const };
  if (kind === "fact") {
    return <polygon points={`0,${-r * 1.3} ${r * 1.3},0 0,${r * 1.3} ${-r * 1.3},0`} {...common} />;
  }
  if (kind === "source") return <rect x={-r} y={-r} width={r * 2} height={r * 2} rx={r * 0.2} {...common} />;
  if (kind === "ghost") {
    return <circle r={r} fill="none" stroke="var(--orbit-fg-3)" strokeWidth={1.2} strokeDasharray="3 2" vectorEffect="non-scaling-stroke" />;
  }
  return <circle r={r} {...common} />;
}

export interface GraphViewProps {
  readonly model: GraphModel;
  readonly positions: Readonly<Record<string, Point>>;
  readonly hiddenKinds: ReadonlySet<GraphKind>;
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
  /** Change the number to move the view to `focusId`. */
  readonly focus: { readonly id: string; readonly tick: number } | null;
}

/** The knowledge graph as SVG. Drag to pan, scroll to zoom. Nodes take focus and answer Enter. */
export function GraphView({ model, positions, hiddenKinds, selectedId, onSelect, focus }: GraphViewProps) {
  const frame = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 720, height: 480 });
  const [view, setView] = useState<Transform>({ x: 0, y: 0, k: 1 });
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ x: number; y: number; moved: number } | null>(null);

  const nodes = useMemo(() => model.nodes.filter((node) => !hiddenKinds.has(node.kind)), [model, hiddenKinds]);
  const shown = useMemo(() => new Set(nodes.map((node) => node.id)), [nodes]);
  const edges = useMemo(
    () => model.edges.filter((edge) => shown.has(edge.from) && shown.has(edge.to)),
    [model, shown],
  );
  const degree = useMemo(() => degrees([...shown], edges), [shown, edges]);
  const activeId = hoverId ?? selectedId;
  const near = useMemo(() => (activeId ? neighbourIds(edges, activeId) : new Set<string>()), [edges, activeId]);

  const fit = useCallback(
    () => setView(fitView(nodes.flatMap((node) => (positions[node.id] ? [positions[node.id] as Point] : [])), size.width, size.height)),
    [nodes, positions, size],
  );

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const box = entry?.contentRect;
      if (box && box.width > 0) setSize({ width: box.width, height: box.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Fit once the layout and the size are known, and again when the set of shown nodes changes.
  // `fit` changes only with the shown nodes, their positions and the size, never with a pan, so a pan does not refit.
  useEffect(() => {
    fit();
  }, [fit]);

  // Each new focus tick moves the view once. `handledTick` stops a later resize or relayout from moving it again.
  const [handledTick, setHandledTick] = useState(0);
  useEffect(() => {
    if (!focus || focus.tick === handledTick) return;
    setHandledTick(focus.tick);
    const point = positions[focus.id];
    if (point) setView((current) => centerOn(current, point, size.width, size.height, 1.1));
  }, [focus, handledTick, positions, size.width, size.height]);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const box = element.getBoundingClientRect();
      const factor = Math.exp(-event.deltaY * 0.0015);
      setView((current) => zoomAt(current, event.clientX - box.left, event.clientY - box.top, factor));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  const onPointerDown = (event: ReactPointerEvent<SVGRectElement>) => {
    drag.current = { x: event.clientX, y: event.clientY, moved: 0 };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };
  const onPointerMove = (event: ReactPointerEvent<SVGRectElement>) => {
    const current = drag.current;
    if (!current) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    drag.current = { x: event.clientX, y: event.clientY, moved: current.moved + Math.abs(dx) + Math.abs(dy) };
    setView((state) => panBy(state, dx, dy));
  };
  const onPointerUp = () => {
    if (drag.current && drag.current.moved < DRAG_THRESHOLD) onSelect(null);
    drag.current = null;
    setDragging(false);
  };

  const zoomBy = (factor: number) => setView((current) => zoomAt(current, size.width / 2, size.height / 2, factor));
  const labelled = (node: GraphNode): boolean =>
    node.id === activeId ||
    near.has(node.id) ||
    view.k >= 2 ||
    (view.k >= 1.1 && (degree[node.id] ?? 0) >= 2) ||
    (view.k >= 0.6 && (degree[node.id] ?? 0) >= 4);

  return (
    <div
      ref={frame}
      className="relative h-[520px] touch-none overflow-hidden rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)]"
    >
      <svg
        width={size.width}
        height={size.height}
        role="group"
        aria-label="Knowledge graph. The list view shows the same notes as text."
        className="block select-none"
        onKeyDown={(event) => {
          if (event.key === "Escape") onSelect(null);
        }}
      >
        <rect
          width={size.width}
          height={size.height}
          fill="transparent"
          className={dragging ? "cursor-grabbing" : "cursor-grab"}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        />
        <g
          data-graph-layer
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`, transformOrigin: "0 0" }}
          className={dragging ? "" : "transition-transform duration-200 motion-reduce:transition-none"}
        >
          <g pointerEvents="none">
            {edges.map((edge) => {
              const a = positions[edge.from];
              const b = positions[edge.to];
              if (!a || !b) return null;
              const lit = activeId !== null && (edge.from === activeId || edge.to === activeId);
              const dim = activeId !== null && !lit;
              return (
                <line
                  key={`${edge.from}>${edge.to}`}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  stroke={lit ? "var(--orbit-fg)" : "var(--orbit-fg-3)"}
                  strokeWidth={lit ? 1.6 : 1}
                  strokeDasharray={edge.resolved ? undefined : "4 3"}
                  opacity={dim ? 0.15 : lit ? 1 : 0.55}
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
          </g>
          {nodes.map((node) => {
            const point = positions[node.id];
            if (!point) return null;
            const selected = node.id === selectedId;
            const dim = activeId !== null && node.id !== activeId && !near.has(node.id);
            const r = (BASE_RADIUS + Math.min(4, (degree[node.id] ?? 0) * 0.6)) / view.k;
            return (
              <g
                key={node.id}
                transform={`translate(${point.x} ${point.y})`}
                tabIndex={0}
                role="button"
                aria-pressed={selected}
                aria-label={`${node.title}, ${KIND_LABEL[node.kind].toLowerCase()}, ${degree[node.id] ?? 0} links`}
                opacity={dim ? 0.3 : 1}
                className="cursor-pointer outline-none [&:focus-visible>circle:first-child]:stroke-[var(--orbit-fg)]"
                onPointerEnter={() => setHoverId(node.id)}
                onPointerLeave={() => setHoverId(null)}
                onFocus={() => setHoverId(node.id)}
                onBlur={() => setHoverId(null)}
                onClick={() => onSelect(node.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelect(node.id);
                  }
                }}
              >
                <circle r={r + 7 / view.k} fill="transparent" stroke="none" />
                {selected ? (
                  <circle r={r + 4 / view.k} fill="none" stroke="var(--orbit-fg)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                ) : null}
                <Shape kind={node.kind} r={r} />
                {labelled(node) ? (
                  <text
                    y={-(r + 6 / view.k)}
                    textAnchor="middle"
                    fontSize={11 / view.k}
                    fill="var(--orbit-fg)"
                    stroke="var(--orbit-bg)"
                    strokeWidth={3 / view.k}
                    paintOrder="stroke"
                    pointerEvents="none"
                  >
                    {node.title.length > 28 ? `${node.title.slice(0, 27)}…` : node.title}
                  </text>
                ) : null}
              </g>
            );
          })}
        </g>
      </svg>
      <div className="absolute top-2 right-2 flex gap-1">
        <IconButton label="Zoom in" onClick={() => zoomBy(1.3)}>
          <Plus aria-hidden="true" />
        </IconButton>
        <IconButton label="Zoom out" onClick={() => zoomBy(1 / 1.3)}>
          <Minus aria-hidden="true" />
        </IconButton>
        <IconButton label="Fit all notes" onClick={fit}>
          <Maximize aria-hidden="true" />
        </IconButton>
      </div>
      <p className="pointer-events-none absolute bottom-2 left-3 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)] tabular-nums">
        {nodes.length} nodes · {edges.length} links · {Math.round(view.k * 100)}% · drag to move, scroll to zoom
      </p>
    </div>
  );
}
