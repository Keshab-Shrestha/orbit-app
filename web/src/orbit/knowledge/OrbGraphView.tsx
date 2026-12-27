import { macDesktop } from "../../lib/macDefaults";
import { Maximize, Minus, Plus, RotateCcw, SlidersHorizontal, Sparkles } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

import type { RagHit } from "../api";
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

export interface OrbGraphViewProps {
  readonly model: GraphModel;
  readonly positions: Readonly<Record<string, Point>>;
  readonly hiddenKinds: ReadonlySet<GraphKind>;
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly focus: { readonly id: string; readonly tick: number } | null;
  readonly ragHits?: ReadonlyArray<RagHit>;
}

interface SimNode {
  readonly id: string;
  readonly kind: GraphKind;
  readonly title: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
}

interface SimEdge {
  readonly from: string;
  readonly to: string;
  readonly resolved: boolean;
  readonly semantic: boolean;
}

const ORB_COLORS: Record<GraphKind, { core: string; glow: string; rim: string }> = {
  note: { core: "#38bdf8", glow: "rgba(56, 189, 248, 0.42)", rim: "rgba(186, 230, 253, 0.85)" },
  fact: { core: "#60a5fa", glow: "rgba(96, 165, 250, 0.45)", rim: "rgba(191, 219, 254, 0.9)" },
  source: { core: "#f59e0b", glow: "rgba(245, 158, 11, 0.4)", rim: "rgba(253, 230, 138, 0.85)" },
  ghost: { core: "#94a3b8", glow: "rgba(148, 163, 184, 0.2)", rim: "rgba(148, 163, 184, 0.65)" },
};

const DRAG_THRESHOLD = 4;

function tokenizeSimple(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
  return new Set(tokens);
}

/** Lightweight semantic auto-links between nodes sharing meaningful terms (for Obsidian-like cluster discovery). */
function computeSemanticEdges(nodes: ReadonlyArray<GraphNode>, existingKeys: Set<string>): SimEdge[] {
  if (nodes.length > 180 || nodes.length < 2) return [];
  const tokenSets = nodes.map((n) => ({
    id: n.id,
    tokens: tokenizeSimple(`${n.title} ${n.body.slice(0, 400)}`),
  }));
  const out: SimEdge[] = [];
  for (let i = 0; i < tokenSets.length; i++) {
    const a = tokenSets[i]!;
    if (a.tokens.size === 0) continue;
    for (let j = i + 1; j < tokenSets.length; j++) {
      const b = tokenSets[j]!;
      if (b.tokens.size === 0) continue;
      if (existingKeys.has(`${a.id}>${b.id}`) || existingKeys.has(`${b.id}>${a.id}`)) continue;
      let shared = 0;
      for (const t of a.tokens) {
        if (b.tokens.has(t)) shared++;
      }
      const union = a.tokens.size + b.tokens.size - shared;
      if (shared >= 2 && union > 0 && shared / union >= 0.18) {
        out.push({ from: a.id, to: b.id, resolved: true, semantic: true });
      }
    }
  }
  return out;
}

/**
 * Interactive Obsidian-style glowing Orb Graph Memory view.
 * Drag orbs to pull connected clusters, pan/zoom the constellation, toggle semantic links,
 * and watch live RAG hits pulse in real time.
 */
export function OrbGraphView({
  model,
  positions,
  hiddenKinds,
  selectedId,
  onSelect,
  focus,
  ragHits = [],
}: OrbGraphViewProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 760, height: 520 });
  const [view, setView] = useState<Transform>({ x: 0, y: 0, k: 1 });
  const viewRef = useRef<Transform>(view);
  useLayoutEffect(() => {
    viewRef.current = view;
  });

  const [hoverId, setHoverId] = useState<string | null>(null);
  const hoverRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    hoverRef.current = hoverId;
  });

  const selectedRef = useRef<string | null>(selectedId);
  useLayoutEffect(() => {
    selectedRef.current = selectedId;
  });

  const [showControls, setShowControls] = useState(false);
  const [showLabels, setShowLabels] = useState(true);
  const [showSemantic, setShowSemantic] = useState(true);
  const [repulsion, setRepulsion] = useState(1450);
  const [linkDist, setLinkDist] = useState(115);
  const [centerPull, setCenterPull] = useState(0.018);

  const physicsRef = useRef({ repulsion, linkDist, centerPull, showLabels, showSemantic });
  useLayoutEffect(() => {
    physicsRef.current = { repulsion, linkDist, centerPull, showLabels, showSemantic };
  });

  const visibleNodes = useMemo(
    () => model.nodes.filter((node) => !hiddenKinds.has(node.kind)),
    [model, hiddenKinds],
  );
  const shownIds = useMemo(() => new Set(visibleNodes.map((n) => n.id)), [visibleNodes]);

  const baseEdges = useMemo<SimEdge[]>(
    () =>
      model.edges
        .filter((e) => shownIds.has(e.from) && shownIds.has(e.to))
        .map((e) => ({ from: e.from, to: e.to, resolved: e.resolved, semantic: Boolean(e.topic) })),
    [model.edges, shownIds],
  );

  const semanticEdges = useMemo<SimEdge[]>(() => {
    if (macDesktop) return [];
    const keys = new Set(baseEdges.map((e) => `${e.from}>${e.to}`));
    return computeSemanticEdges(visibleNodes, keys);
  }, [visibleNodes, baseEdges]);

  const activeEdges = useMemo(
    () => (showSemantic ? [...baseEdges, ...semanticEdges] : baseEdges.filter(e => !e.semantic)),
    [baseEdges, semanticEdges, showSemantic],
  );

  const degreeMap = useMemo(() => degrees([...shownIds], activeEdges), [shownIds, activeEdges]);
  const ragRankMap = useMemo(() => {
    const map = new Map<string, { rank: number; score: number }>();
    ragHits.forEach((hit, idx) => {
      if (!map.has(hit.nodeId)) {
        map.set(hit.nodeId, { rank: idx + 1, score: hit.score });
      }
    });
    return map;
  }, [ragHits]);
  const ragRef = useRef(ragRankMap);
  useLayoutEffect(() => {
    ragRef.current = ragRankMap;
  });

  // Live physics simulation state.
  const simNodesRef = useRef<Map<string, SimNode>>(new Map());
  const dragStateRef = useRef<{
    kind: "node" | "pan";
    nodeId?: string;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: number;
  } | null>(null);

  // Sync graph nodes into physics simulation while preserving positions & velocities.
  useEffect(() => {
    const prev = simNodesRef.current;
    const next = new Map<string, SimNode>();
    const cx = 550;
    const cy = 300;
    visibleNodes.forEach((node, index) => {
      const existing = prev.get(node.id);
      const deg = degreeMap[node.id] ?? 0;
      const radius = Math.min(20, 6.5 + Math.sqrt(deg) * 2.5 + (node.kind === "source" ? 1 : 0));
      if (existing) {
        existing.radius = radius;
        next.set(node.id, existing);
      } else {
        const pos = positions[node.id];
        const angle = (index / Math.max(1, visibleNodes.length)) * Math.PI * 2;
        const spread = 120 + (index % 5) * 35;
        next.set(node.id, {
          id: node.id,
          kind: node.kind,
          title: node.title,
          x: pos?.x ?? cx + Math.cos(angle) * spread,
          y: pos?.y ?? cy + Math.sin(angle) * spread,
          vx: 0,
          vy: 0,
          radius,
        });
      }
    });
    simNodesRef.current = next;
  }, [visibleNodes, degreeMap, positions]);

  const fit = useCallback(() => {
    const pts = [...simNodesRef.current.values()].map((n) => ({ x: n.x, y: n.y }));
    setView(fitView(pts, size.width, size.height));
  }, [size.width, size.height]);

  useEffect(() => {
    fit();
  }, [visibleNodes.length, size.width, size.height, fit]);

  const [handledTick, setHandledTick] = useState(0);
  useEffect(() => {
    if (!focus || focus.tick === handledTick) return;
    setHandledTick(focus.tick);
    const sim = simNodesRef.current.get(focus.id);
    const point = sim ? { x: sim.x, y: sim.y } : positions[focus.id];
    if (point) setView((cur) => centerOn(cur, point, size.width, size.height, 1.25));
  }, [focus, handledTick, positions, size.width, size.height]);

  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const box = entry?.contentRect;
      if (box && box.width > 0) setSize({ width: box.width, height: box.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Re-scatter orbs into an energetic burst.
  const rescatter = () => {
    const nodes = [...simNodesRef.current.values()];
    nodes.forEach((n, idx) => {
      const angle = idx * 2.39996;
      const dist = 60 + Math.sqrt(idx + 1) * 42;
      n.x = 550 + Math.cos(angle) * dist;
      n.y = 300 + Math.sin(angle) * dist;
      n.vx = Math.cos(angle) * 2.2;
      n.vy = Math.sin(angle) * 2.2;
    });
    setTimeout(fit, 80);
  };

  // Physics + glowing orb canvas render loop.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    const cx = 550;
    const cy = 300;
    const edgesSnapshot = activeEdges;

    const tick = (ts: number) => {
      raf = requestAnimationFrame(tick);
      const tSec = ts / 1000;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.max(1, Math.round(size.width * dpr));
      const targetH = Math.max(1, Math.round(size.height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const nodes = [...simNodesRef.current.values()];
      const byId = simNodesRef.current;
      const { repulsion: rep, linkDist: targetLen, centerPull: gravity, showLabels: labelsOn } = physicsRef.current;
      const draggedId = dragStateRef.current?.kind === "node" ? dragStateRef.current.nodeId : undefined;

      // 1. Repulsion between pairs.
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i]!;
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j]!;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist2 = Math.max(120, dx * dx + dy * dy);
          const dist = Math.sqrt(dist2);
          const f = rep / dist2;
          const fx = (dx / dist) * f;
          const fy = (dy / dist) * f;
          if (a.id !== draggedId) {
            a.vx -= fx;
            a.vy -= fy;
          }
          if (b.id !== draggedId) {
            b.vx += fx;
            b.vy += fy;
          }
        }
      }

      // 2. Spring attraction along edges.
      for (const edge of edgesSnapshot) {
        const a = byId.get(edge.from);
        const b = byId.get(edge.to);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.max(1, Math.hypot(dx, dy));
        const desired = edge.semantic ? targetLen * 1.25 : targetLen;
        const k = edge.semantic ? 0.012 : 0.028;
        const force = (dist - desired) * k;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        if (a.id !== draggedId) {
          a.vx += fx;
          a.vy += fy;
        }
        if (b.id !== draggedId) {
          b.vx -= fx;
          b.vy -= fy;
        }
      }

      // 3. Center gravity + damping + gentle orbital breath.
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i]!;
        if (n.id === draggedId) {
          n.vx = 0;
          n.vy = 0;
          continue;
        }
        n.vx += (cx - n.x) * gravity;
        n.vy += (cy - n.y) * gravity;
        n.vx += Math.sin(tSec * 0.7 + i * 1.3) * 0.018;
        n.vy += Math.cos(tSec * 0.6 + i * 1.7) * 0.018;
        n.vx *= 0.86;
        n.vy *= 0.86;
        n.x += Math.max(-14, Math.min(14, n.vx));
        n.y += Math.max(-14, Math.min(14, n.vy));
      }

      // Render.
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size.width, size.height);

      const curView = viewRef.current;
      const activeId = hoverRef.current ?? selectedRef.current;
      const near = activeId ? neighbourIds(edgesSnapshot, activeId) : new Set<string>();
      const ragRanks = ragRef.current;
      const hasRag = ragRanks.size > 0;

      ctx.save();
      ctx.translate(curView.x, curView.y);
      ctx.scale(curView.k, curView.k);

      // Draw edges.
      for (const edge of edgesSnapshot) {
        const a = byId.get(edge.from);
        const b = byId.get(edge.to);
        if (!a || !b) continue;
        const isLit =
          activeId !== null
            ? edge.from === activeId || edge.to === activeId
            : hasRag
              ? ragRanks.has(edge.from) || ragRanks.has(edge.to)
              : false;
        const isDim = (activeId !== null || hasRag) && !isLit;

        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        if (edge.semantic) {
          ctx.setLineDash([4 / curView.k, 4 / curView.k]);
          ctx.strokeStyle = isLit
            ? "rgba(167, 139, 250, 0.72)"
            : isDim
              ? "rgba(148, 163, 184, 0.08)"
              : "rgba(167, 139, 250, 0.24)";
        } else if (!edge.resolved) {
          ctx.setLineDash([3 / curView.k, 3 / curView.k]);
          ctx.strokeStyle = isLit
            ? "rgba(148, 163, 184, 0.65)"
            : isDim
              ? "rgba(148, 163, 184, 0.08)"
              : "rgba(148, 163, 184, 0.28)";
        } else {
          ctx.setLineDash([]);
          ctx.strokeStyle = isLit
            ? "rgba(96, 165, 250, 0.85)"
            : isDim
              ? "rgba(148, 163, 184, 0.1)"
              : "rgba(148, 163, 184, 0.34)";
        }
        ctx.lineWidth = (isLit ? 1.8 : 1.0) / curView.k;
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Draw glowing orbs.
      for (const n of nodes) {
        const palette = ORB_COLORS[n.kind];
        const ragHit = ragRanks.get(n.id);
        const isSelected = n.id === selectedRef.current;
        const isHover = n.id === hoverRef.current;
        const isFocus = isSelected || isHover || near.has(n.id);
        const dimmed = !macDesktop && (
          (activeId !== null && !isFocus) ||
          (hasRag && !ragHit && !isFocus));

        const pulse = ragHit ? 1 + 0.14 * Math.sin(tSec * 4.2 - ragHit.rank) : 1;
        const r = n.radius * (isSelected || isHover ? 1.18 : 1) * pulse;
        ctx.globalAlpha = dimmed ? 0.24 : 1;

        // Outer luminous aura.
        const auraR = r * (ragHit || isSelected || isHover ? 3.2 : 2.3);
        const grad = ctx.createRadialGradient(n.x, n.y, r * 0.2, n.x, n.y, auraR);
        grad.addColorStop(0, ragHit ? "rgba(56, 189, 248, 0.58)" : palette.glow);
        grad.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(n.x, n.y, auraR, 0, Math.PI * 2);
        ctx.fill();

        if (n.kind === "ghost") {
          ctx.beginPath();
          ctx.setLineDash([3 / curView.k, 2.5 / curView.k]);
          ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
          ctx.strokeStyle = palette.rim;
          ctx.lineWidth = 1.4 / curView.k;
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          // Glowing orb body.
          const orbGrad = ctx.createRadialGradient(
            n.x - r * 0.32,
            n.y - r * 0.32,
            r * 0.1,
            n.x,
            n.y,
            r,
          );
          orbGrad.addColorStop(0, "#ffffff");
          orbGrad.addColorStop(0.32, palette.core);
          orbGrad.addColorStop(1, "rgba(15, 23, 42, 0.72)");
          ctx.fillStyle = orbGrad;
          ctx.beginPath();
          ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = isSelected || isHover || ragHit ? "#ffffff" : palette.rim;
          ctx.lineWidth = ((isSelected || isHover || ragHit ? 1.8 : 0.9) / curView.k);
          ctx.stroke();
        }

        // RAG match rank ring.
        if (ragHit) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, r + 4 / curView.k, 0, Math.PI * 2);
          ctx.strokeStyle = "rgba(56, 189, 248, 0.95)";
          ctx.lineWidth = 1.5 / curView.k;
          ctx.stroke();
        }

        // Labels (when zoomed in, hovered, selected, or RAG matched).
        const showThisLabel =
          (labelsOn && (curView.k >= 0.78 || n.radius >= 9.5)) ||
          isSelected ||
          isHover ||
          Boolean(ragHit);
        if (showThisLabel && !dimmed) {
          const fontSize = Math.max(10, Math.min(13, 11.5 / Math.sqrt(curView.k)));
          ctx.font = `${isSelected || isHover || ragHit ? "600" : "500"} ${fontSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          const label = ragHit ? `#${ragHit.rank} ${n.title}` : n.title;
          const short = label.length > 26 ? `${label.slice(0, 25)}…` : label;
          ctx.fillStyle = "rgba(15, 23, 42, 0.65)";
          ctx.fillText(short, n.x + 0.5 / curView.k, n.y + r + 5 / curView.k);
          ctx.fillStyle = isSelected || isHover || ragHit ? "#f8fafc" : "rgba(226, 232, 240, 0.88)";
          ctx.fillText(short, n.x, n.y + r + 4.5 / curView.k);
        }
        ctx.globalAlpha = 1;
      }

      ctx.restore();
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [activeEdges, size.width, size.height]);

  // Coordinate helper: screen pointer -> world coords.
  const hitTestNode = (clientX: number, clientY: number): SimNode | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const v = viewRef.current;
    const wx = (sx - v.x) / v.k;
    const wy = (sy - v.y) / v.k;
    let closest: SimNode | null = null;
    let bestD = Infinity;
    for (const n of simNodesRef.current.values()) {
      const hitR = Math.max(12 / v.k, n.radius + 5 / v.k);
      const d = Math.hypot(n.x - wx, n.y - wy);
      if (d <= hitR && d < bestD) {
        bestD = d;
        closest = n;
      }
    }
    return closest;
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const hit = hitTestNode(e.clientX, e.clientY);
    dragStateRef.current = hit
      ? {
          kind: "node",
          nodeId: hit.id,
          startX: e.clientX,
          startY: e.clientY,
          lastX: e.clientX,
          lastY: e.clientY,
          moved: 0,
        }
      : {
          kind: "pan",
          startX: e.clientX,
          startY: e.clientY,
          lastX: e.clientX,
          lastY: e.clientY,
          moved: 0,
        };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const ds = dragStateRef.current;
    if (!ds) {
      const hit = hitTestNode(e.clientX, e.clientY);
      setHoverId(hit?.id ?? null);
      return;
    }
    const dx = e.clientX - ds.lastX;
    const dy = e.clientY - ds.lastY;
    ds.moved += Math.hypot(dx, dy);
    ds.lastX = e.clientX;
    ds.lastY = e.clientY;
    if (ds.kind === "node" && ds.nodeId) {
      const node = simNodesRef.current.get(ds.nodeId);
      if (node) {
        node.x += dx / viewRef.current.k;
        node.y += dy / viewRef.current.k;
      }
    } else if (ds.kind === "pan") {
      setView((cur) => panBy(cur, dx, dy));
    }
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const ds = dragStateRef.current;
    dragStateRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!ds || ds.moved > DRAG_THRESHOLD) return;
    if (ds.kind === "node" && ds.nodeId) {
      onSelect(ds.nodeId);
    } else if (ds.kind === "pan") {
      onSelect(null);
    }
  };

  const zoom = (factor: number) =>
    setView((cur) => zoomAt(cur, factor, size.width / 2, size.height / 2));

  return (
    <div
      ref={frameRef}
      data-testid="orb-graph-view"
      className="orbit-memory-orb-stage relative h-[clamp(23rem,57svh,35rem)] w-full overflow-hidden rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)]"
    >
      <canvas
        ref={canvasRef}
        aria-label={`Orb memory graph of ${visibleNodes.length} nodes and ${activeEdges.length} connections`}
        className="block h-full w-full touch-none cursor-grab active:cursor-grabbing"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => {
          dragStateRef.current = null;
          setHoverId(null);
        }}
        onWheel={(e) => {
          e.preventDefault();
          const rect = e.currentTarget.getBoundingClientRect();
          setView((cur) =>
            zoomAt(cur, e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - rect.left, e.clientY - rect.top),
          );
        }}
      />

      {/* Top-left hint + RAG status */}
      <div className="pointer-events-none absolute top-3 left-3 flex flex-wrap items-center gap-2">
        <span className="rounded-full border border-[var(--orbit-border)] bg-[var(--orbit-float-bg)] px-2.5 py-1 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)] backdrop-blur-md">
          Drag orbs to play · Scroll to zoom
        </span>
        {ragHits.length > 0 ? (
          <span className="inline-flex items-center gap-1 rounded-full border border-sky-400/40 bg-sky-500/15 px-2.5 py-1 text-[length:var(--orbit-text-caption)] font-medium text-sky-300 backdrop-blur-md">
            <Sparkles className="size-3" />
            {ragHits.length} RAG hits lit
          </span>
        ) : null}
      </div>

      {/* Top-right Obsidian-style graph physics controls */}
      <div className="absolute top-3 right-3 flex items-center gap-1.5">
        <IconButton label="Re-scatter orbs" onClick={rescatter}>
          <RotateCcw aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Graph physics controls"
          onClick={() => setShowControls((v) => !v)}
        >
          <SlidersHorizontal aria-hidden="true" />
        </IconButton>
      </div>

      {showControls ? (
        <div className="orbit-glass-bar absolute top-12 right-3 z-20 flex w-64 flex-col gap-3 rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] p-3.5 text-[length:var(--orbit-text-caption)]">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[var(--orbit-fg)]">Orb Physics</span>
            <span className="text-[var(--orbit-fg-3)]">
              {visibleNodes.length} nodes · {activeEdges.length} links
            </span>
          </div>
          <label className="flex flex-col gap-1 text-[var(--orbit-fg-2)]">
            <span className="flex justify-between">
              <span>Repel force</span>
              <span className="tabular-nums">{repulsion}</span>
            </span>
            <input
              type="range"
              min={400}
              max={3200}
              step={50}
              value={repulsion}
              onChange={(e) => setRepulsion(Number(e.target.value))}
              className="accent-sky-400"
            />
          </label>
          <label className="flex flex-col gap-1 text-[var(--orbit-fg-2)]">
            <span className="flex justify-between">
              <span>Link distance</span>
              <span className="tabular-nums">{linkDist}px</span>
            </span>
            <input
              type="range"
              min={55}
              max={220}
              step={5}
              value={linkDist}
              onChange={(e) => setLinkDist(Number(e.target.value))}
              className="accent-sky-400"
            />
          </label>
          <label className="flex flex-col gap-1 text-[var(--orbit-fg-2)]">
            <span className="flex justify-between">
              <span>Center pull</span>
              <span className="tabular-nums">{centerPull.toFixed(3)}</span>
            </span>
            <input
              type="range"
              min={0.004}
              max={0.06}
              step={0.002}
              value={centerPull}
              onChange={(e) => setCenterPull(Number(e.target.value))}
              className="accent-sky-400"
            />
          </label>
          <div className="flex flex-col gap-1.5 border-t border-[var(--orbit-border-subtle)] pt-2">
            <label className="flex cursor-pointer items-center justify-between text-[var(--orbit-fg-2)]">
              <span>{macDesktop ? "Shared topics" : "Semantic auto-links"}</span>
              <input
                type="checkbox"
                checked={showSemantic}
                onChange={(e) => setShowSemantic(e.target.checked)}
                className="accent-sky-400"
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between text-[var(--orbit-fg-2)]">
              <span>Show node labels</span>
              <input
                type="checkbox"
                checked={showLabels}
                onChange={(e) => setShowLabels(e.target.checked)}
                className="accent-sky-400"
              />
            </label>
          </div>
        </div>
      ) : null}

      {/* Bottom-left hover card */}
      {hoverId ? (
        <div className="pointer-events-none absolute bottom-3 left-3 rounded-[var(--orbit-radius-sm)] border border-[var(--orbit-border)] bg-[var(--orbit-float-bg)] px-2.5 py-1 text-[length:var(--orbit-text-caption)] backdrop-blur-md">
          <span className="font-medium text-[var(--orbit-fg)]">
            {model.byId.get(hoverId)?.title}
          </span>
          <span className="ml-2 text-[var(--orbit-fg-3)]">
            {KIND_LABEL[model.byId.get(hoverId)?.kind ?? "note"]}
          </span>
        </div>
      ) : null}

      {/* Bottom-right zoom controls */}
      <div className="absolute right-3 bottom-3 flex gap-1">
        <IconButton label="Zoom in" onClick={() => zoom(1.25)}>
          <Plus aria-hidden="true" />
        </IconButton>
        <IconButton label="Zoom out" onClick={() => zoom(1 / 1.25)}>
          <Minus aria-hidden="true" />
        </IconButton>
        <IconButton label="Fit graph in view" onClick={fit}>
          <Maximize aria-hidden="true" />
        </IconButton>
      </div>
    </div>
  );
}
