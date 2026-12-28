import { Maximize, Minus, Plus, SlidersHorizontal, Sparkles } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useTheme } from "../../hooks/useTheme";
import { macDesktop } from "../../lib/macDefaults";
import type { RagHit } from "../api";
import { IconButton } from "../ui";
import { useVoiceActions } from "../voice/voiceActions";
import { KIND_LABEL, type GraphKind, type GraphModel } from "./brainModel";
import {
  centerOn,
  degrees,
  fitView,
  layoutGraph,
  neighbourIds,
  panBy,
  zoomAt,
  type Transform,
} from "./forceLayout";
import { placeLabels, stepForces, type MapEdge, type MapNode, type Spacing } from "./mapForces";

export interface MemoryMapProps {
  readonly model: GraphModel;
  /** Ids that the filters hide. */
  readonly filtered?: ReadonlySet<string> | null;
  readonly hiddenKinds: ReadonlySet<GraphKind>;
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly focus: { readonly id: string; readonly tick: number } | null;
  readonly ragHits?: ReadonlyArray<RagHit>;
}

const WORLD = { width: 1100, height: 600 };
const LAYOUT_STEPS = 160;
/** A large library gets fewer layout steps, so the page opens without a pause. */
const LAYOUT_BUDGET = 40_000;
const DRAG_THRESHOLD = 4;
const FOCUS_ZOOM = 1.25;
const FONT = "-apple-system, BlinkMacSystemFont, sans-serif";
/** The heat of the layout falls each frame. The map stops drawing when the heat is gone. */
const COOLING = 0.975;
const COLD = 0.02;
const DRAG_HEAT = 0.35;
const EMPTY: ReadonlyArray<RagHit> = [];

const PALETTE = {
  light: {
    note: "#4f6f9f", fact: "#7a57b8", source: "#b06a1c", ghost: "#8a8f98",
    link: "#8a93a3", topic: "#7a57b8", similar: "#0f7f76", hit: "#0b7fc4",
  },
  dark: {
    note: "#8fb0de", fact: "#b79cf0", source: "#e3a866", ghost: "#7d838d",
    link: "#8b93a1", topic: "#b79cf0", similar: "#6fd0c4", hit: "#5cc0ff",
  },
} as const;

type Drag = { readonly nodeId: string | null; x: number; y: number; moved: number };

/**
 * The flat map of notes and links. Drag a note to pull its group. Drag the background to move.
 * The map draws only while something moves. A settled map uses no CPU time.
 */
export function MemoryMap({
  model,
  filtered,
  hiddenKinds,
  selectedId,
  onSelect,
  focus,
  ragHits = EMPTY,
}: MemoryMapProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [showControls, setShowControls] = useState(false);
  const [showLabels, setShowLabels] = useState(true);
  const [showTopics, setShowTopics] = useState(true);
  const [spacing, setSpacing] = useState<Spacing>({ repel: 1450, distance: 115, pull: 0.018 });
  const dark = useTheme().resolvedTheme === "dark";
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");

  const nodes = useMemo(
    () => model.nodes.filter((node) => !hiddenKinds.has(node.kind) && !filtered?.has(node.id)),
    [model, hiddenKinds, filtered],
  );
  const links = useMemo<MapEdge[]>(() => {
    const shown = new Set(nodes.map((node) => node.id));
    return model.edges
      .filter((edge) => shown.has(edge.from) && shown.has(edge.to))
      .map((edge) => ({
        from: edge.from,
        to: edge.to,
        kind: edge.similarity ? "similar" : edge.topic ? "topic" : edge.resolved ? "link" : "open",
      }));
  }, [model.edges, nodes]);
  const hasTopics = links.some((edge) => edge.kind === "topic" || edge.kind === "similar");
  const edges = useMemo(
    () => (showTopics ? links : links.filter((edge) => edge.kind === "link" || edge.kind === "open")),
    [links, showTopics],
  );
  const ranks = useMemo(() => {
    const map = new Map<string, number>();
    ragHits.forEach((hit, index) => {
      if (!map.has(hit.nodeId)) map.set(hit.nodeId, index + 1);
    });
    return map;
  }, [ragHits]);

  const sim = useRef(new Map<string, MapNode>());
  const view = useRef<Transform | null>(null);
  /** Where the view moves to. Null means that it stays. */
  const glide = useRef<Transform | null>(null);
  const heat = useRef(0);
  // The view follows the layout until the owner moves it.
  const following = useRef(true);
  const drag = useRef<Drag | null>(null);
  const frame = useRef(0);
  const paint = useRef<() => void>(() => {});
  const handledTick = useRef(0);

  const redraw = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(() => paint.current());
  }, []);
  const box = () => {
    const canvas = canvasRef.current;
    return { width: canvas?.clientWidth || 1, height: canvas?.clientHeight || 1 };
  };
  const whole = () => {
    const { width, height } = box();
    // The legend and the controls take the bottom of the map.
    return fitView([...sim.current.values()], width, height - 56, 64);
  };

  // Notes keep their place when the library changes. Only new notes get a start point.
  useEffect(() => {
    const prev = sim.current;
    const known = Object.fromEntries([...prev].map(([id, node]) => [id, { x: node.x, y: node.y }]));
    const fresh = nodes.some((node) => !prev.has(node.id));
    const places = fresh
      ? layoutGraph(nodes.map((node) => node.id), edges, {
          ...WORLD,
          iterations: Math.max(8, Math.min(LAYOUT_STEPS, Math.round(LAYOUT_BUDGET / nodes.length))),
          initial: known,
        })
      : {};
    const degree = degrees(nodes.map((node) => node.id), edges);
    sim.current = new Map(
      nodes.map((node) => {
        const at = prev.get(node.id) ?? places[node.id] ?? { x: WORLD.width / 2, y: WORLD.height / 2 };
        const radius = Math.min(16, 5 + Math.sqrt(degree[node.id] ?? 0) * 2.2);
        return [node.id, { id: node.id, kind: node.kind, title: node.title, x: at.x, y: at.y, vx: 0, vy: 0, radius }];
      }),
    );
    if (!still) heat.current = Math.max(heat.current, prev.size && !fresh ? 0.3 : 1);
    redraw();
  }, [nodes, edges, still, redraw]);

  useLayoutEffect(() => {
    paint.current = () => {
      frame.current = 0;
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      const { width, height } = box();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }

      const held = drag.current?.nodeId ?? null;
      const moving = heat.current > COLD;
      if (moving) {
        stepForces(sim.current, edges, spacing, heat.current, held, WORLD);
        heat.current *= COOLING;
      }
      const to = following.current ? whole() : glide.current;
      const from = view.current;
      const arrived = !to || !from || still || Math.abs(to.x - from.x) + Math.abs(to.y - from.y) < 0.5;
      const shown = !to || !from ? (to ?? from ?? whole())
        : arrived ? to
        : { x: from.x + (to.x - from.x) * 0.2, y: from.y + (to.y - from.y) * 0.2, k: from.k + (to.k - from.k) * 0.2 };
      view.current = shown;
      if (arrived) glide.current = null;

      const colors = PALETTE[dark ? "dark" : "light"];
      const text = getComputedStyle(canvas).color;
      const { x: ox, y: oy, k } = shown;
      const at = (node: MapNode) => ({ x: node.x * k + ox, y: node.y * k + oy });
      const active = hoverId ?? selectedId;
      const near = active ? neighbourIds(edges, active) : null;
      const isLit = (id: string) => (near ? id === active || near.has(id) : ranks.size ? ranks.has(id) : true);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      for (const edge of edges) {
        const from = sim.current.get(edge.from);
        const to = sim.current.get(edge.to);
        if (!from || !to) continue;
        const touches = active !== null && (edge.from === active || edge.to === active);
        const a = at(from);
        const b = at(to);
        ctx.globalAlpha = touches ? 0.95 : near || ranks.size ? 0.12 : 0.45;
        ctx.strokeStyle = edge.kind === "topic" ? colors.topic : edge.kind === "similar" ? colors.similar : colors.link;
        ctx.setLineDash(edge.kind === "link" ? [] : edge.kind === "open" ? [2, 4] : [5, 5]);
        ctx.lineWidth = touches ? 1.8 : 1;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      const labels: { id: string; text: string; x: number; y: number; width: number; strong: boolean; weight: number }[] = [];
      for (const node of sim.current.values()) {
        const rank = ranks.get(node.id);
        const strong = node.id === active || node.id === selectedId || rank !== undefined;
        const p = at(node);
        const r = Math.min(strong ? 7 : 5, Math.max(2.5, node.radius * 0.55 * Math.sqrt(k)));
        if (p.x < -80 || p.y < -40 || p.x > width + 80 || p.y > height + 40) continue;
        ctx.globalAlpha = isLit(node.id) ? 1 : 0.25;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        if (node.kind === "ghost") {
          ctx.strokeStyle = colors.ghost;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        } else {
          ctx.fillStyle = rank === undefined ? colors[node.kind] : colors.hit;
          ctx.fill();
        }
        if (strong) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, r + 3.5, 0, Math.PI * 2);
          ctx.strokeStyle = rank === undefined ? text : colors.hit;
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
        if ((showLabels && isLit(node.id)) || strong) {
          const title = rank === undefined ? node.title : `#${rank} ${node.title}`;
          const short = title.length > 28 ? `${title.slice(0, 27)}…` : title;
          ctx.font = `${strong ? 600 : 500} 11px ${FONT}`;
          labels.push({
            id: node.id, text: short, x: p.x, y: p.y + r + 5, strong,
            width: ctx.measureText(short).width,
            weight: (strong ? 1000 : 0) + node.radius,
          });
        }
      }
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillStyle = text;
      for (const label of placeLabels(labels)) {
        ctx.globalAlpha = label.strong ? 1 : 0.78;
        ctx.font = `${label.strong ? 600 : 500} 11px ${FONT}`;
        ctx.fillText(label.text, label.x, label.y);
      }
      ctx.globalAlpha = 1;
      canvas.dataset.settled = String(!moving && arrived);
      if (moving || !arrived) redraw();
    };
    redraw();
  }, [edges, spacing, hoverId, selectedId, ranks, showLabels, dark, still, redraw]);

  useEffect(() => {
    if (!focus || focus.tick === handledTick.current) return;
    handledTick.current = focus.tick;
    const node = sim.current.get(focus.id);
    if (!node) return;
    const { width, height } = box();
    following.current = false;
    glide.current = centerOn(view.current ?? whole(), node, width, height, FOCUS_ZOOM);
    redraw();
  }, [focus, nodes, redraw]);

  // React adds passive wheel listeners. This one must stop the page from scrolling.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const step = Math.max(-0.3, Math.min(0.3, -event.deltaY * (event.ctrlKey ? 0.01 : 0.002)));
      following.current = false;
      glide.current = null;
      view.current = zoomAt(view.current ?? whole(), event.clientX - rect.left, event.clientY - rect.top, Math.exp(step));
      redraw();
    };
    const resize = new ResizeObserver(redraw);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    resize.observe(canvas);
    return () => {
      canvas.removeEventListener("wheel", onWheel);
      resize.disconnect();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [redraw]);

  const zoom = (factor: number) => {
    const { width, height } = box();
    following.current = false;
    glide.current = zoomAt(glide.current ?? view.current ?? whole(), width / 2, height / 2, factor);
    redraw();
  };
  const fit = () => {
    following.current = true;
    redraw();
    return "Showing the whole memory map.";
  };
  const space = (next: Partial<Spacing>) => {
    setSpacing({ ...spacing, ...next });
    heat.current = 1;
  };
  useVoiceActions(macDesktop ? [
    { phrases: ["fit memory map", "show whole map", "fit memory orb", "show whole orb", "expand memory orb"], run: fit },
    { phrases: ["zoom memory in"], run: () => { zoom(1.25); return "Zoomed in."; } },
    { phrases: ["zoom memory out"], run: () => { zoom(0.8); return "Zoomed out."; } },
  ] : []);

  const hit = (clientX: number, clientY: number): MapNode | null => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const { x, y, k } = view.current ?? whole();
    const wx = (clientX - rect.left - x) / k;
    const wy = (clientY - rect.top - y) / k;
    let found: MapNode | null = null;
    let best = Infinity;
    for (const node of sim.current.values()) {
      const distance = Math.hypot(node.x - wx, node.y - wy);
      if (distance <= Math.max(12 / k, node.radius + 5 / k) && distance < best) {
        best = distance;
        found = node;
      }
    }
    return found;
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const held = drag.current;
    if (!held) {
      setHoverId(hit(event.clientX, event.clientY)?.id ?? null);
      return;
    }
    const dx = event.clientX - held.x;
    const dy = event.clientY - held.y;
    held.x = event.clientX;
    held.y = event.clientY;
    held.moved += Math.hypot(dx, dy);
    if (held.moved <= DRAG_THRESHOLD) return;
    following.current = false;
    glide.current = null;
    const node = held.nodeId ? sim.current.get(held.nodeId) : undefined;
    if (node) {
      const { k } = view.current ?? whole();
      node.x += dx / k;
      node.y += dy / k;
      if (!still) heat.current = Math.max(heat.current, DRAG_HEAT);
    } else view.current = panBy(view.current ?? whole(), dx, dy);
    redraw();
  };

  const hovered = hoverId ? model.byId.get(hoverId) : undefined;
  return (
    <div
      data-testid="memory-map"
      className="orbit-memory-map relative h-[clamp(23rem,57svh,35rem)] w-full overflow-hidden rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)]"
    >
      <canvas
        ref={canvasRef}
        aria-label={`Memory map of ${nodes.length} ${nodes.length === 1 ? "note" : "notes"} and ${edges.length} ${edges.length === 1 ? "link" : "links"}`}
        className={`block h-full w-full touch-none text-foreground active:cursor-grabbing ${hoverId ? "cursor-pointer" : "cursor-grab"}`}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { nodeId: hit(event.clientX, event.clientY)?.id ?? null, x: event.clientX, y: event.clientY, moved: 0 };
        }}
        onPointerMove={onPointerMove}
        onPointerUp={() => {
          const held = drag.current;
          drag.current = null;
          if (held && held.moved <= DRAG_THRESHOLD) onSelect(held.nodeId);
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onPointerLeave={() => setHoverId(null)}
      />

      <div className="orbit-memory-hint pointer-events-none absolute bottom-3 left-3 flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
        {hovered ? (
          <span>
            <span className="font-medium text-[var(--orbit-fg)]">{hovered.title}</span> · {KIND_LABEL[hovered.kind]}
          </span>
        ) : (
          <span>
            {model.nodes.length ? "Drag to move · Scroll to zoom · Select a note" : "Add a note or import a file to start your map."}
          </span>
        )}
        {edges.some((edge) => edge.kind === "topic") && <span className="flex items-center gap-1 text-violet-700 dark:text-violet-300"><span className="w-5 border-t-2 border-dashed" />Shared topic</span>}
        {edges.some((edge) => edge.kind === "similar") && <span className="flex items-center gap-1 text-teal-700 dark:text-teal-300"><span className="w-5 border-t-2 border-dashed" />Similar meaning</span>}
        {ragHits.length > 0 && (
          <span className="inline-flex items-center gap-1 font-medium text-sky-700 dark:text-sky-300">
            <Sparkles className="size-3" />
            {ragHits.length} search {ragHits.length === 1 ? "match" : "matches"}
          </span>
        )}
      </div>

      {showControls && (
        <div role="group" aria-label="Map spacing" className="absolute right-3 bottom-16 z-20 flex w-64 flex-col gap-3 rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] bg-[var(--orbit-float-bg)] p-3.5 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)] shadow-[var(--orbit-shadow-float)]">
          {([
            ["Space between notes", "repel", 400, 3200, 50],
            ["Link length", "distance", 55, 220, 5],
            ["Pull to center", "pull", 0.004, 0.06, 0.002],
          ] as const).map(([label, key, min, max, step]) => (
            <label key={key} className="flex flex-col gap-1">
              {label}
              <input type="range" min={min} max={max} step={step} value={spacing[key]} className="accent-[var(--orbit-accent)]"
                onChange={(event) => space({ [key]: Number(event.target.value) })} />
            </label>
          ))}
          {hasTopics && (
            <label className="flex cursor-pointer items-center justify-between">
              Shared topics
              <input type="checkbox" checked={showTopics} onChange={(event) => setShowTopics(event.target.checked)} />
            </label>
          )}
          <label className="flex cursor-pointer items-center justify-between">
            Names
            <input type="checkbox" checked={showLabels} onChange={(event) => setShowLabels(event.target.checked)} />
          </label>
        </div>
      )}

      <div className="absolute right-3 bottom-3 flex items-center gap-0.5 rounded-full border border-[var(--orbit-border)] bg-[var(--orbit-float-bg)] p-1 shadow-[var(--orbit-shadow-sm)]">
        <IconButton label="Map spacing" aria-expanded={showControls} onClick={() => setShowControls(!showControls)}>
          <SlidersHorizontal aria-hidden="true" />
        </IconButton>
        <IconButton label="Zoom out" onClick={() => zoom(0.8)}>
          <Minus aria-hidden="true" />
        </IconButton>
        <IconButton label="Zoom in" onClick={() => zoom(1.25)}>
          <Plus aria-hidden="true" />
        </IconButton>
        <IconButton label="Show the whole map" onClick={fit}>
          <Maximize aria-hidden="true" />
        </IconButton>
      </div>
    </div>
  );
}
