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
import type { FolderDot } from "./folderGroups";
import { GroupKey } from "./GroupKey";
import { groupMap, islandMap, noteMap, type DotBox, type IslandPlace } from "./groupMap";
import { drawCluster } from "./starClusters";
import { GROUP_COLORS, NAMED_DOTS, plainName, strongestLines, type Islands } from "./mapGroups";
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
import { fitDisk, MAP_RADIUS, MAP_WORLD, roundMap } from "./roundMap";
import {
  DEFAULT_SPACING,
  entryPoint,
  placeLabels,
  stepForces,
  type MapEdge,
  type MapNode,
  type Spacing,
} from "./mapForces";

export interface MemoryMapProps {
  readonly model: GraphModel;
  /** Ids that the filters hide. */
  readonly filtered?: ReadonlySet<string> | null;
  readonly hiddenKinds: ReadonlySet<GraphKind>;
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly focus: { readonly id: string; readonly tick: number } | null;
  readonly ragHits?: ReadonlyArray<RagHit>;
  /** Dots that stand for a folder. */
  readonly folders?: ReadonlyMap<string, FolderDot>;
  /** The colour number of each dot. A dot without a number has the colour of its kind. */
  readonly colors?: ReadonlyMap<string, number>;
  /** What each colour stands for. Without names, a colour is a group of linked dots. */
  readonly colorNames?: ReadonlyArray<string>;
  /** Every note of a large library, folder by folder. */
  readonly islands?: Islands | null;
  /** What the map shows. The view fits again when this changes. */
  readonly scope?: string;
  readonly grouped?: boolean;
  /** Without this, the map options have no switch for folders. */
  readonly onGrouped?: ((grouped: boolean) => void) | undefined;
}

const DRAG_THRESHOLD = 4;
const FOCUS_ZOOM = 1.25;
const FONT = "-apple-system, BlinkMacSystemFont, sans-serif";
/** The heat of the layout falls each frame. The map stops drawing when the heat is gone. */
const COOLING = 0.975;
const COLD = 0.02;
const DRAG_HEAT = 0.35;
const EMPTY: ReadonlyArray<RagHit> = [];
const NO_FOLDERS: ReadonlyMap<string, FolderDot> = new Map();
const NO_ISLES = { places: [], gap: 0 };
const NO_COLORS: ReadonlyMap<string, number> = new Map();
const NO_NAMES: ReadonlyArray<string> = [];
/** The share of the map that clusters and names can take. The rest is space between the islands. */
const FULL = 0.5;
/** The space for one note in the cluster of its folder. */
const STAR_ROOM = { least: 2.9, most: 4.6 };
/** The clear space at the top, the sides and the bottom of a map with names. */
const EDGE = { top: macDesktop ? 78 : 30, side: 70, bottom: 84 };
/** The least space between two dots of a map with names, when the owner did not change it. */
const NAMED_GAP = 20;
const NAME_LENGTH = 26;
const shortName = (name: string) =>
  name.length > NAME_LENGTH ? `${name.slice(0, NAME_LENGTH - 1)}…` : name;
const PANEL =
  "absolute right-3 bottom-16 z-20 flex w-64 flex-col rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] bg-[var(--orbit-float-bg)] text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)] shadow-[var(--orbit-shadow-float)]";
const PALETTE = {
  light: {
    note: "#414853",
    fact: "#187c47",
    source: "#b57915",
    ghost: "#838a92",
    link: "#5c6571",
    topic: "#896021",
    similar: "#16795e",
    hit: "#ad5c00",
  },
  dark: {
    note: "#e0e2e5",
    fact: "#80d58c",
    source: "#ffd264",
    ghost: "#949aa2",
    link: "#b2b8bd",
    topic: "#ebc77e",
    similar: "#8bd7af",
    hit: "#ffbf58",
  },
} as const;

type Drag = {
  readonly pointerId: number;
  readonly panOnly: boolean;
  readonly nodeId: string | null;
  x: number;
  y: number;
  moved: number;
};

export const notesLabel = (count: number) => `${count} ${count === 1 ? "note" : "notes"}`;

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
  folders = NO_FOLDERS,
  colors: colorOf = NO_COLORS,
  colorNames = NO_NAMES,
  islands = null,
  scope = "all",
  grouped = false,
  onGrouped,
}: MemoryMapProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [panel, setPanel] = useState(false);
  const [names, setNames] = useState("auto");
  const [showTopics, setShowTopics] = useState(true);
  const [spacing, setSpacing] = useState<Spacing>(DEFAULT_SPACING);
  // Only a reason to draw again. The class on the page tells which theme it shows.
  const { resolvedTheme } = useTheme();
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
    () =>
      showTopics ? links : links.filter((edge) => edge.kind === "link" || edge.kind === "open"),
    [links, showTopics],
  );
  const isNamed = nodes.length <= NAMED_DOTS;
  /** The lines to draw when no dot is active. A map with many dots draws none. */
  const restLines = useMemo(() => {
    if (!isNamed) return new Set<string>();
    const shown = new Set(edges.map((edge) => `${edge.from}\n${edge.to}`));
    return new Set(
      strongestLines(model.edges.filter((edge) => shown.has(`${edge.from}\n${edge.to}`))).map(
        (edge) => `${edge.from}\n${edge.to}`,
      ),
    );
  }, [model.edges, edges, isNamed]);
  const ranks = useMemo(() => {
    const map = new Map<string, number>();
    ragHits.forEach((hit, index) => {
      if (!map.has(hit.nodeId)) map.set(hit.nodeId, index + 1);
    });
    return map;
  }, [ragHits]);

  const sim = useRef(new Map<string, MapNode>());
  const topology = useRef("");
  /** The last layout. New notes join it without moving the others. */
  const homes = useRef<{ scope: string; points: ReadonlyMap<string, Point> }>({
    scope,
    points: new Map(),
  });
  /** The folders behind the notes, when the map shows every note of a large library. */
  const isles = useRef<{ places: ReadonlyArray<IslandPlace>; gap: number }>(NO_ISLES);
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
    if (sim.current.size > 1 && (sim.current.size <= NAMED_DOTS || isles.current.places.length)) {
      const { top, side, bottom } = EDGE;
      const points = [...sim.current.values()].map((p) => p.home ?? p);
      const fitted = fitView(points, width - 2 * side, Math.max(1, height - top - bottom), 0);
      return { ...fitted, x: fitted.x + side, y: fitted.y + top };
    }
    let extent = MAP_RADIUS;
    for (const p of sim.current.values())
      extent = Math.max(extent, Math.hypot(p.x - MAP_RADIUS, p.y - MAP_RADIUS));
    return fitDisk(width, height, extent, macDesktop);
  };

  useEffect(() => {
    const prev = sim.current;
    const ids = nodes.map((node) => node.id);
    const signature = JSON.stringify([scope, !!islands, ids, edges.map((edge) => [edge.from, edge.to])]);
    if (signature === topology.current) {
      for (const node of nodes) {
        const point = prev.get(node.id)!;
        if (point.title !== node.title || point.kind !== node.kind) {
          prev.set(node.id, { ...point, title: node.title, kind: node.kind });
        }
      }
      redraw();
      return;
    }
    topology.current = signature;
    const isSame = homes.current.scope === scope;
    const known = isSame ? Object.fromEntries(homes.current.points) : undefined;
    const isNote = scope.startsWith("note:");
    const degree = degrees(ids, edges);
    const mostLinks = Math.max(1, ...Object.values(degree));
    const { width, height } = box();
    const area = {
      width: Math.max(280, width - 2 * EDGE.side),
      height: Math.max(220, height - EDGE.top - EDGE.bottom),
    };
    // Many folders have smaller clusters, so that all of them fit with their names.
    const counts = [...folders.values()].map((folder) => folder.count);
    let starRoom = STAR_ROOM.most;
    const needed = () =>
      counts.reduce((sum, count) => {
        const size = 2 * starRoom * Math.sqrt(count);
        return sum + Math.max(110, size) * (size + 24);
      }, 0);
    while (starRoom > STAR_ROOM.least && needed() > FULL * area.width * area.height) starRoom -= 0.1;
    const radiusOf = (id: string) => {
      const count = folders.get(id)?.count;
      if (count !== undefined) return Math.max(7, starRoom * Math.sqrt(count));
      return isNamed
        ? 3.5 + 4.5 * Math.sqrt((degree[id] ?? 0) / mostLinks)
        : Math.min(8, 2.25 + Math.sqrt(degree[id] ?? 0) * 0.84);
    };
    const boxes = nodes.map((node): DotBox => {
      const name = folders.has(node.id) ? plainName(folders.get(node.id)!.name) : node.title;
      return {
        id: node.id,
        radius: radiusOf(node.id),
        width: shortName(name).length * 6.6,
        group: colorOf.get(node.id),
      };
    });
    const isleMap = islands && islandMap(islands, degree, area);
    isles.current = isleMap ?? NO_ISLES;
    const points = isleMap
      ? isleMap.points
      : !isNamed
      ? roundMap(ids, edges, known).points
      : isNote
        ? noteMap(boxes, area)
        : groupMap(boxes, model.edges, area, isSame ? homes.current.points : undefined);
    homes.current = { scope, points };
    if (!isSame) {
      following.current = true;
      glide.current = null;
    }
    sim.current = new Map(
      nodes.map((node, index) => {
        const home = points.get(node.id)!;
        const previous = prev.get(node.id);
        const start =
          still || ids.length < 2 ? home : (previous ?? entryPoint(home, index));
        const radius = radiusOf(node.id);
        return [
          node.id,
          {
            id: node.id,
            kind: node.kind,
            title: node.title,
            home,
            radius,
            x: start.x,
            y: start.y,
            vx: still ? 0 : (previous?.vx ?? 0),
            vy: still ? 0 : (previous?.vy ?? 0),
          },
        ];
      }),
    );
    heat.current = nodes.length > 1 && (!still || spacing !== DEFAULT_SPACING) ? 1 : 0;
    redraw();
  }, [nodes, edges, model.edges, folders, colorOf, islands, isNamed, scope, spacing, still, redraw]);

  useLayoutEffect(() => {
    paint.current = () => {
      const { places, gap } = isles.current;
      const world = isNamed
        ? { ...MAP_WORLD, gap: NAMED_GAP }
        : places.length
          ? { ...MAP_WORLD, gap }
          : MAP_WORLD;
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
      if (still && heat.current > COLD) {
        for (const node of sim.current.values()) {
          if (node.home && node.id !== held) Object.assign(node, node.home, { vx: 0, vy: 0 });
        }
        if (spacing !== DEFAULT_SPACING) {
          for (let h = 1; h > COLD; h *= 0.8) {
            stepForces(sim.current, edges, spacing, h, held, world);
          }
        }
        heat.current = 0;
      }
      const moving = heat.current > COLD;
      if (moving) {
        stepForces(sim.current, edges, spacing, heat.current, held, world);
        heat.current *= COOLING;
      }
      const to = following.current ? whole() : glide.current;
      const from = view.current;
      const arrived =
        !to || !from || still || Math.abs(to.x - from.x) + Math.abs(to.y - from.y) < 0.5;
      const shown =
        !to || !from
          ? (to ?? from ?? whole())
          : arrived
            ? to
            : {
                x: from.x + (to.x - from.x) * 0.2,
                y: from.y + (to.y - from.y) * 0.2,
                k: from.k + (to.k - from.k) * 0.2,
              };
      view.current = shown;
      if (arrived) glide.current = null;

      const dark = document.documentElement.classList.contains("dark");
      const colors = PALETTE[dark ? "dark" : "light"];
      const paints = GROUP_COLORS[dark ? "dark" : "light"];
      const paintOf = (node: MapNode) => {
        const group = node.kind === "note" ? colorOf.get(node.id) : undefined;
        return (group === undefined ? undefined : paints[group]) ?? colors[node.kind];
      };
      const text = getComputedStyle(canvas).color;
      const { x: ox, y: oy, k } = shown;
      const at = (node: MapNode) => ({ x: node.x * k + ox, y: node.y * k + oy });
      // The dot under the pointer can leave the map.
      const active = hoverId && sim.current.has(hoverId) ? hoverId : selectedId;
      const near = active ? neighbourIds(edges, active) : null;
      const isLit = (id: string) =>
        near ? id === active || near.has(id) : ranks.size ? ranks.has(id) : true;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const density = Math.min(1, Math.sqrt(160 / Math.max(1, sim.current.size)));
      const wide = places.length ? whole().k * 2 : fitDisk(width, height, MAP_RADIUS, macDesktop).k * 1.4;
      const detail = isNamed || k > wide;
      const showNames = names === "always" || (names === "auto" && detail);
      if (isNamed && !near && !ranks.size) {
        // A soft light behind each dot. In a group the lights join, so the group has a visible area.
        const reach = 95 * Math.sqrt(k);
        for (const node of sim.current.values()) {
          if (node.kind !== "note" || !paints[colorOf.get(node.id) ?? -1]) continue;
          const p = at(node);
          const light = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, reach);
          light.addColorStop(0, `${paintOf(node)}${dark ? "1f" : "1a"}`);
          light.addColorStop(1, `${paintOf(node)}00`);
          ctx.fillStyle = light;
          ctx.fillRect(p.x - reach, p.y - reach, 2 * reach, 2 * reach);
        }
      }
      for (const { x, y, radius, group } of places) {
        const tint = paints[group ?? -1];
        if (!tint) continue;
        const reach = radius * k * 1.5 + 14;
        const cx = x * k + ox;
        const cy = y * k + oy;
        const light = ctx.createRadialGradient(cx, cy, 0, cx, cy, reach);
        light.addColorStop(0, `${tint}${dark ? "38" : "2b"}`);
        light.addColorStop(1, `${tint}00`);
        ctx.fillStyle = light;
        ctx.fillRect(cx - reach, cy - reach, 2 * reach, 2 * reach);
      }
      for (const edge of edges) {
        const from = sim.current.get(edge.from);
        const to = sim.current.get(edge.to);
        if (!from || !to) continue;
        const touches = active !== null && (edge.from === active || edge.to === active);
        if (!touches && !restLines.has(`${edge.from}\n${edge.to}`)) continue;
        const a = at(from);
        const b = at(to);
        ctx.globalAlpha = touches
          ? 0.8
          : near || ranks.size
            ? 0.07
            : colorOf.get(edge.from) === colorOf.get(edge.to)
              ? 0.5
              : 0.2;
        const isInside = colorOf.has(from.id) && colorOf.get(from.id) === colorOf.get(to.id);
        ctx.strokeStyle = touches && active
          ? paintOf(sim.current.get(active)!)
          : isInside
            ? paintOf(from)
            : colorOf.size || edge.kind === "link" || edge.kind === "open"
              ? colors.link
              : edge.kind === "topic"
                ? colors.topic
                : colors.similar;
        ctx.setLineDash(edge.kind === "open" ? [2, 4] : []);
        ctx.lineWidth = touches ? 1.45 : detail ? 0.95 : 0.75;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      const labels: {
        id: string;
        text: string;
        x: number;
        y: number;
        width: number;
        strong: boolean;
        weight: number;
        /** The second place for the name of a folder. */
        above: number | null;
      }[] = [];
      for (const node of sim.current.values()) {
        const rank = ranks.get(node.id);
        const folder = folders.get(node.id);
        const strong = node.id === active || node.id === selectedId || rank !== undefined;
        const p = at(node);
        const size = node.radius * (isNamed ? 1 : 0.45 + 0.55 * density) * Math.sqrt(k);
        const r = folder
          ? node.radius * k
          : Math.min(isNamed ? 12 : 7, Math.max(strong ? 4 : 1.65, size));
        if (p.x < -80 || p.y < -40 || p.x > width + 80 || p.y > height + 40) continue;
        ctx.globalAlpha = isLit(node.id) ? 1 : 0.18;
        const paint = rank === undefined ? paintOf(node) : colors.hit;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        if (node.kind === "ghost") {
          ctx.strokeStyle = colors.ghost;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        } else if (folder) {
          // A folder is a cluster with one star for each note.
          const cluster = {
            id: node.id,
            name: folder.name,
            tone: "folder",
            group: colorOf.get(node.id),
            isNote: false,
            stars: folder.count,
            radius: node.radius,
          } as const;
          drawCluster(ctx, cluster, p.x, p.y, r / node.radius, node.id === active, dark);
        } else {
          ctx.fillStyle = paint;
          ctx.fill();
        }
        if (strong) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, r * (folder ? 1.12 : 1) + 3.5, 0, Math.PI * 2);
          ctx.strokeStyle = rank === undefined ? text : colors.hit;
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
        if (
          ((showNames && isLit(node.id)) || strong || folder) &&
          p.x >= 0 &&
          p.x <= width &&
          p.y >= 0 &&
          p.y <= height
        ) {
          const name = folder ? plainName(folder.name) : node.title;
          const short = shortName(rank === undefined || folder ? name : `#${rank} ${name}`);
          ctx.font = `${strong ? 600 : 500} 11px ${FONT}`;
          const half = ctx.measureText(short).width / 2 + 4;
          labels.push({
            id: node.id,
            text: short,
            x: Math.max(half, Math.min(width - half, p.x)),
            y: p.y + r + 19 > height ? p.y - r - 18 : p.y + r + (folder ? 7 : 5),
            strong,
            width: half * 2,
            weight: (node.id === active ? 2000 : strong ? 1000 : folder ? 100 : 0) + node.radius,
            above: folder ? p.y - r - 18 : null,
          });
        }
      }
      for (const { id, name, x, y, radius } of places) {
        const px = x * k + ox;
        const py = y * k + oy;
        if (!name || near || px < 0 || px > width || py < 0 || py > height) continue;
        const short = shortName(name);
        ctx.font = `500 11px ${FONT}`;
        labels.push({
          id,
          text: short,
          x: px,
          y: py + radius * k + 3,
          strong: false,
          width: ctx.measureText(short).width + 8,
          weight: 100 + radius,
          above: py - radius * k - 16,
        });
      }
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillStyle = text;
      const below = placeLabels(labels);
      const placed = new Set(below);
      const above = labels.flatMap((label) =>
        label.above === null || placed.has(label) ? [] : [{ ...label, y: label.above }],
      );
      const named = above.length
        ? placeLabels([...below.map((label) => ({ ...label, weight: label.weight + 1e4 })), ...above])
        : below;
      for (const label of named) {
        ctx.globalAlpha = label.strong ? 1 : 0.78;
        ctx.font = `${label.strong ? 600 : 500} 11px ${FONT}`;
        if (label.strong) {
          ctx.save();
          ctx.fillStyle = dark ? "rgba(16,17,20,0.95)" : "rgba(255,255,255,0.95)";
          ctx.beginPath();
          ctx.roundRect(label.x - label.width / 2, label.y - 3, label.width, 17, 5);
          ctx.fill();
          ctx.restore();
        } else if (label.above !== null) {
          ctx.lineJoin = "round";
          ctx.lineWidth = 3;
          ctx.strokeStyle = dark ? "rgba(16,17,20,0.95)" : "rgba(255,255,255,0.95)";
          ctx.strokeText(label.text, label.x, label.y);
        }
        ctx.fillText(label.text, label.x, label.y);
      }
      ctx.globalAlpha = 1;
      canvas.dataset.settled = String(!moving && arrived);
      if (moving || !arrived) redraw();
    };
    redraw();
  }, [edges, restLines, isNamed, colorOf, folders, spacing, hoverId, selectedId, ranks, names, resolvedTheme, still, redraw]);

  useEffect(() => {
    if (!focus || focus.tick === handledTick.current) return;
    handledTick.current = focus.tick;
    // A folder or one note with its links already fits.
    if (scope !== "all") return;
    const node = sim.current.get(focus.id);
    if (!node) return;
    const { width, height } = box();
    following.current = false;
    const target = heat.current > COLD && spacing === DEFAULT_SPACING ? (node.home ?? node) : node;
    glide.current = centerOn(view.current ?? whole(), target, width, height, FOCUS_ZOOM);
    redraw();
  }, [focus, nodes, scope, spacing, redraw]);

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
      view.current = zoomAt(
        view.current ?? whole(),
        event.clientX - rect.left,
        event.clientY - rect.top,
        Math.exp(step),
      );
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
    glide.current = null;
    redraw();
    return "Showing the whole memory map.";
  };
  const space = (next: Partial<Spacing>) => {
    setSpacing({ ...spacing, ...next });
    heat.current = 1;
  };
  useVoiceActions(
    macDesktop
      ? [
          {
            phrases: [
              "fit memory map",
              "show whole map",
              "fit memory orb",
              "show whole orb",
              "expand memory orb",
            ],
            run: fit,
          },
          {
            phrases: ["zoom memory in"],
            run: () => {
              zoom(1.25);
              return "Zoomed in.";
            },
          },
          {
            phrases: ["zoom memory out"],
            run: () => {
              zoom(0.8);
              return "Zoomed out.";
            },
          },
        ]
      : [],
  );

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
      const reach = folders.has(node.id) ? Math.max(12, node.radius * k) : 12;
      if (distance <= reach / k && distance < best) {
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
    if (held.pointerId !== event.pointerId) return;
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

  const endDrag = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const held = drag.current;
    if (!held || held.pointerId !== event.pointerId) return;
    drag.current = null;
    if (held.nodeId && !still && held.moved > DRAG_THRESHOLD) {
      heat.current = Math.max(heat.current, DRAG_HEAT);
      redraw();
    }
    if (event.type !== "pointerup" || held.panOnly || held.moved > DRAG_THRESHOLD) return;
    onSelect(held.nodeId);
  };

  const hovered = hoverId ? model.byId.get(hoverId) : undefined;
  const hoveredFolder = hoverId ? folders.get(hoverId) : undefined;
  const count = nodes.reduce((sum, { id }) => sum + (folders.get(id)?.count ?? 1), 0);
  return (
    <div
      data-testid="memory-map"
      className="orbit-memory-map relative h-[clamp(23rem,57svh,35rem)] w-full overflow-hidden rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)]"
    >
      <canvas
        ref={canvasRef}
        aria-label={`Memory map of ${notesLabel(count)}${folders.size ? ` in ${folders.size} ${folders.size === 1 ? "folder" : "folders"}` : ""} and ${edges.length} ${edges.length === 1 ? "link" : "links"}`}
        className={`block h-full w-full touch-none text-foreground active:cursor-grabbing ${hoverId ? "cursor-pointer" : "cursor-grab"}`}
        onContextMenu={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          if (drag.current || (event.button !== 0 && event.button !== 2)) return;
          const panOnly = event.button === 2 || (macDesktop && event.ctrlKey);
          if (panOnly) {
            event.preventDefault();
            setHoverId(null);
          }
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = {
            pointerId: event.pointerId,
            panOnly,
            nodeId: panOnly ? null : (hit(event.clientX, event.clientY)?.id ?? null),
            x: event.clientX,
            y: event.clientY,
            moved: 0,
          };
        }}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onPointerLeave={() => setHoverId(null)}
      />

      <div className="orbit-memory-hint pointer-events-none absolute bottom-3 left-3 flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
        {hoveredFolder ? (
          <span>
            <span className="font-medium text-[var(--orbit-fg)]">{hoveredFolder.name}</span> ·{" "}
            {notesLabel(hoveredFolder.count)} · Click to open
          </span>
        ) : hovered ? (
          <span>
            <span className="font-medium text-[var(--orbit-fg)]">{hovered.title}</span> ·{" "}
            {KIND_LABEL[hovered.kind]}
          </span>
        ) : (
          <span>
            {model.nodes.length
              ? `${folders.size ? "Click a folder to open it" : "Click a note to see its links"} · Scroll to zoom`
              : "Add a note or import a file to start your map."}
          </span>
        )}
        {colorOf.size > 0 && <GroupKey names={colorNames} />}
        {!colorOf.size && edges.some((edge) => edge.kind === "topic") && (
          <span className="flex items-center gap-1 text-amber-800 dark:text-amber-300">
            <span className="w-5 border-t" />
            Shared topic
          </span>
        )}
        {!colorOf.size && edges.some((edge) => edge.kind === "similar") && (
          <span className="flex items-center gap-1 text-emerald-800 dark:text-emerald-300">
            <span className="w-5 border-t" />
            Similar meaning
          </span>
        )}
        {ragHits.length > 0 && (
          <span className="inline-flex items-center gap-1 font-medium text-amber-800 dark:text-amber-300">
            <Sparkles className="size-3" />
            {ragHits.length} search {ragHits.length === 1 ? "match" : "matches"}
          </span>
        )}
      </div>

      {panel && (
        <div role="group" aria-label="Map spacing" className={`${PANEL} gap-3 p-3.5`}>
          {(
            [
              ["Space between notes", "repel", 400, 3200, 50],
              ["Link length", "distance", 55, 220, 5],
              ["Pull to center", "pull", 0.004, 0.06, 0.002],
            ] as const
          ).map(([label, key, min, max, step]) => (
            <label key={key} className="flex flex-col gap-1">
              {label}
              <input
                type="range"
                min={min}
                max={max}
                step={step}
                value={spacing[key]}
                className="accent-[var(--orbit-accent)]"
                onChange={(event) => space({ [key]: Number(event.target.value) })}
              />
            </label>
          ))}
          {onGrouped && (
            <label className="flex cursor-pointer items-center justify-between">
              Group by folder
              <input
                type="checkbox"
                checked={grouped}
                onChange={(event) => onGrouped(event.target.checked)}
              />
            </label>
          )}
          {hasTopics && (
            <label className="flex cursor-pointer items-center justify-between">
              Shared topics
              <input
                type="checkbox"
                checked={showTopics}
                onChange={(event) => setShowTopics(event.target.checked)}
              />
            </label>
          )}
          <label className="flex cursor-pointer items-center justify-between">
            Names
            <select
              className="rounded-md border bg-background px-2 py-1"
              value={names}
              onChange={(event) => setNames(event.target.value)}
            >
              <option value="auto">Automatic</option>
              <option value="always">Always</option>
              <option value="focus">On focus</option>
            </select>
          </label>
        </div>
      )}

      <div className="absolute right-3 bottom-3 flex items-center gap-0.5 rounded-full border border-[var(--orbit-border)] bg-[var(--orbit-float-bg)] p-1 shadow-[var(--orbit-shadow-sm)]">
        <IconButton
          label="Map spacing"
          aria-expanded={panel}
          onClick={() => setPanel(!panel)}
        >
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
