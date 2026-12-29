import { Folder, FolderOpen, Maximize, Minus, Plus, SlidersHorizontal, Sparkles, X } from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useTheme } from "../../hooks/useTheme";
import { macDesktop } from "../../lib/macDefaults";
import type { RagHit } from "../api";
import { IconButton } from "../ui";
import { useVoiceActions } from "../voice/voiceActions";
import { KIND_LABEL, type GraphKind, type GraphModel } from "./brainModel";
import {
  buildFolderTree,
  folderPath,
  groupNotes,
  mergeLines,
  type FolderDot,
  type FolderGroups,
  type MapDot,
} from "./folderGroups";
import {
  centerOn,
  degrees,
  neighbourIds,
  panBy,
  zoomAt,
  type Point,
  type Transform,
} from "./forceLayout";
import { fitDisk, MAP_RADIUS, MAP_WORLD, noteGap, openDisk, roundMap } from "./roundMap";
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
}

const DRAG_THRESHOLD = 4;
const FOCUS_ZOOM = 1.25;
const FONT = "-apple-system, BlinkMacSystemFont, sans-serif";
/** The heat of the layout falls each frame. The map stops drawing when the heat is gone. */
const COOLING = 0.975;
const COLD = 0.02;
const DRAG_HEAT = 0.35;
const EMPTY: ReadonlyArray<RagHit> = [];
const NONE: ReadonlySet<string> = new Set();
const GROUP_KEY = "orbit.memory.folders";
const FOLDER_MAX = 14;
const PANEL =
  "absolute right-3 bottom-16 z-20 flex w-64 flex-col rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] bg-[var(--orbit-float-bg)] text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)] shadow-[var(--orbit-shadow-float)]";
const CRUMB =
  "max-w-48 cursor-pointer truncate rounded-md px-1.5 py-0.5 hover:bg-[var(--orbit-surface-2)] hover:text-[var(--orbit-fg)] focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)]";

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

const notesLabel = (count: number) => `${count} ${count === 1 ? "note" : "notes"}`;

/** The folders as buttons. An open folder keeps its row, so the keyboard focus stays in place. */
function FolderRows({
  groups,
  titles,
  onFolder,
  onNote,
}: {
  readonly groups: FolderGroups;
  readonly titles: ReadonlyMap<string, MapDot>;
  readonly onFolder: (folder: FolderDot) => void;
  readonly onNote: (id: string) => void;
}) {
  const row = (id: string, depth: number): ReactNode => {
    const folder = groups.folders.get(id);
    const members = groups.opened.get(id);
    return (
      <li key={id}>
        <button
          type="button"
          aria-expanded={folder && members !== undefined}
          aria-label={folder && `${folder.name}, ${notesLabel(folder.count)}`}
          onClick={() => (folder ? onFolder(folder) : onNote(id))}
          style={{ paddingInlineStart: 8 + depth * 14 }}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md py-1 pe-2 text-left hover:bg-[var(--orbit-surface-2)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--orbit-fg)]"
        >
          {folder &&
            (members ? (
              <FolderOpen aria-hidden="true" className="size-3.5 shrink-0" />
            ) : (
              <Folder aria-hidden="true" className="size-3.5 shrink-0" />
            ))}
          <span className="min-w-0 flex-1 truncate">{folder?.name ?? titles.get(id)?.title}</span>
          {folder && <span className="tabular-nums">{folder.count}</span>}
        </button>
        {members && <ul>{members.map((member) => row(member, depth + 1))}</ul>}
      </li>
    );
  };
  return <ul>{groups.top.filter((id) => groups.folders.has(id)).map((id) => row(id, 0))}</ul>;
}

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
  const [panel, setPanel] = useState<"spacing" | "folders" | null>(null);
  const [grouped, setGrouped] = useState(() => localStorage.getItem(GROUP_KEY) !== "off");
  /** The innermost open folder. The folders around it are open too. */
  const [openId, setOpenId] = useState<string | null>(null);
  const [names, setNames] = useState("auto");
  const [showTopics, setShowTopics] = useState(true);
  const [spacing, setSpacing] = useState<Spacing>(DEFAULT_SPACING);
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
  const noteEdges = useMemo(
    () =>
      showTopics ? links : links.filter((edge) => edge.kind === "link" || edge.kind === "open"),
    [links, showTopics],
  );
  const tree = useMemo(() => buildFolderTree(model), [model]);
  const closed = useMemo(
    () => (tree && grouped ? groupNotes(tree, nodes, NONE) : null),
    [tree, grouped, nodes],
  );
  const groups = useMemo(() => {
    const open = folderPath(tree, openId);
    return closed && tree && open.length ? groupNotes(tree, nodes, new Set(open)) : closed;
  }, [tree, closed, nodes, openId]);
  const dots = groups?.dots ?? nodes;
  const edges = useMemo(
    () => (groups ? mergeLines(noteEdges, groups.dotOf) : noteEdges),
    [groups, noteEdges],
  );
  const dotOf = (id: string) => groups?.dotOf.get(id) ?? id;
  const ranks = useMemo(() => {
    const map = new Map<string, number>();
    ragHits.forEach((hit, index) => {
      const id = groups?.dotOf.get(hit.nodeId) ?? hit.nodeId;
      if (!map.has(id)) map.set(id, index + 1);
    });
    return map;
  }, [ragHits, groups]);
  const selectedDot = selectedId === null ? null : dotOf(selectedId);

  // A note that is chosen elsewhere opens its folder. Search matches do so only when they are
  // all in one folder. If not, the map marks the closed folders.
  const chosenKey = `${selectedId} ${focus?.tick} ${focus?.id}`;
  const hitsKey = ragHits.map((hit) => hit.nodeId).join("\n");
  const [seen, setSeen] = useState({ chosen: "", tick: 0, hits: "" });
  if (seen.chosen !== chosenKey || seen.hits !== hitsKey) {
    setSeen({ chosen: chosenKey, tick: focus?.tick ?? 0, hits: hitsKey });
    const isHidden = (id: string) => dotOf(id) !== id;
    const chosen = focus && focus.tick !== seen.tick ? focus.id : selectedId;
    if (seen.chosen !== chosenKey && chosen !== null) {
      if (isHidden(chosen)) setOpenId(tree?.folderOf.get(chosen)?.id ?? null);
    } else if (selectedId === null) {
      const holders = new Set(
        ragHits.flatMap(({ nodeId }) =>
          isHidden(nodeId) ? [tree?.folderOf.get(nodeId)?.id ?? null] : [],
        ),
      );
      if (holders.size === 1) setOpenId([...holders][0]!);
    }
  }

  const sim = useRef(new Map<string, MapNode>());
  const topology = useRef("");
  /** The places before a folder opens. A folder that closes puts the map back as it was. */
  const base = useRef<{ key: string; points: ReadonlyMap<string, Point>; isOpen: boolean }>({
    key: "",
    points: new Map(),
    isOpen: false,
  });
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
    let extent = MAP_RADIUS;
    if (base.current.isOpen) {
      // An open folder pushes the map to one side. Center on what is there.
      let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
      for (const { x, y } of sim.current.values()) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
      extent = Math.max(extent, (right - left) / 2, (bottom - top) / 2);
      const fitted = fitDisk(width, height, extent, macDesktop);
      return {
        ...fitted,
        x: fitted.x + (MAP_RADIUS - (left + right) / 2) * fitted.k,
        y: fitted.y + (MAP_RADIUS - (top + bottom) / 2) * fitted.k,
      };
    }
    for (const p of sim.current.values())
      extent = Math.max(extent, Math.hypot(p.x - MAP_RADIUS, p.y - MAP_RADIUS));
    return fitDisk(width, height, extent, macDesktop);
  };

  useEffect(() => {
    const prev = sim.current;
    const ids = dots.map((node) => node.id);
    const signature = JSON.stringify([ids, edges.map((edge) => [edge.from, edge.to])]);
    if (signature === topology.current) {
      for (const node of dots) {
        const point = prev.get(node.id)!;
        if (point.title !== node.title || point.kind !== node.kind) {
          prev.set(node.id, { ...point, title: node.title, kind: node.kind });
        }
      }
      redraw();
      return;
    }
    topology.current = signature;
    const opened = groups?.opened ?? new Map<string, ReadonlyArray<string>>();
    const baseIds = opened.size && closed ? closed.top : ids;
    const baseEdges = opened.size && closed ? mergeLines(noteEdges, closed.dotOf) : edges;
    const key = JSON.stringify([baseIds, baseEdges.map((edge) => [edge.from, edge.to])]);
    if (key !== base.current.key) {
      const known = Object.fromEntries(base.current.points);
      base.current = { key, points: roundMap(baseIds, baseEdges, known).points, isOpen: false };
    }
    base.current.isOpen = opened.size > 0;
    let points = base.current.points;
    const from = new Map<string, Point>();
    for (const [id, members] of opened) {
      const center = points.get(id)!;
      points = openDisk(points, id, members, noteGap(ids.length));
      for (const member of members) from.set(member, from.get(id) ?? center);
    }
    const degree = degrees(ids, edges);
    sim.current = new Map(
      dots.map((node, index) => {
        const home = points.get(node.id)!;
        const previous = prev.get(node.id);
        const door = from.get(node.id);
        const entry = door
          ? { x: door.x + (home.x - door.x) * 0.2, y: door.y + (home.y - door.y) * 0.2 }
          : entryPoint(home, index);
        const start = still || ids.length < 2 ? home : (previous ?? entry);
        const count = groups?.folders.get(node.id)?.count;
        const radius =
          count === undefined
            ? Math.min(8, 2.25 + Math.sqrt(degree[node.id] ?? 0) * 0.84)
            : Math.min(FOLDER_MAX, 4.5 + 0.6 * Math.sqrt(count));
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
    heat.current = dots.length > 1 && (!still || spacing !== DEFAULT_SPACING) ? 1 : 0;
    redraw();
  }, [dots, edges, noteEdges, groups, closed, spacing, still, redraw]);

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
      if (still && heat.current > COLD) {
        for (const node of sim.current.values()) {
          if (node.home && node.id !== held) Object.assign(node, node.home, { vx: 0, vy: 0 });
        }
        if (spacing !== DEFAULT_SPACING) {
          for (let h = 1; h > COLD; h *= 0.8) {
            stepForces(sim.current, edges, spacing, h, held, MAP_WORLD);
          }
        }
        heat.current = 0;
      }
      const moving = heat.current > COLD;
      if (moving) {
        stepForces(sim.current, edges, spacing, heat.current, held, MAP_WORLD);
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

      const colors = PALETTE[dark ? "dark" : "light"];
      const text = getComputedStyle(canvas).color;
      const { x: ox, y: oy, k } = shown;
      const at = (node: MapNode) => ({ x: node.x * k + ox, y: node.y * k + oy });
      // A folder that opens under the pointer leaves the map.
      const active = hoverId && sim.current.has(hoverId) ? hoverId : selectedDot;
      const near = active ? neighbourIds(edges, active) : null;
      const isLit = (id: string) =>
        near ? id === active || near.has(id) : ranks.size ? ranks.has(id) : true;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const density = Math.min(1, Math.sqrt(160 / Math.max(1, sim.current.size)));
      const detail =
        sim.current.size <= 8 || k > fitDisk(width, height, MAP_RADIUS, macDesktop).k * 1.4;
      const showNames = names === "always" || (names === "auto" && detail);
      for (const edge of edges) {
        const from = sim.current.get(edge.from);
        const to = sim.current.get(edge.to);
        if (!from || !to) continue;
        const touches = active !== null && (edge.from === active || edge.to === active);
        const a = at(from);
        const b = at(to);
        ctx.globalAlpha = touches
          ? 0.93
          : near || ranks.size
            ? 0.1
            : edge.kind === "link"
              ? 0.45
              : 0.29;
        ctx.strokeStyle =
          edge.kind === "topic"
            ? colors.topic
            : edge.kind === "similar"
              ? colors.similar
              : colors.link;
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
        const folder = groups?.folders.get(node.id);
        const strong = node.id === active || node.id === selectedDot || rank !== undefined;
        const p = at(node);
        const size = node.radius * (0.45 + 0.55 * density) * Math.sqrt(k);
        const r = folder
          ? Math.min(FOLDER_MAX, Math.max(5, size))
          : Math.min(7, Math.max(strong ? 4 : 1.65, size));
        if (p.x < -80 || p.y < -40 || p.x > width + 80 || p.y > height + 40) continue;
        ctx.globalAlpha = isLit(node.id) ? 1 : 0.25;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        if (node.kind === "ghost") {
          ctx.strokeStyle = colors.ghost;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        } else if (folder) {
          // A tinted disk with a ring and a center: the shape alone tells a folder from a note.
          const lit = ctx.globalAlpha;
          ctx.fillStyle = ctx.strokeStyle = rank === undefined ? colors.source : colors.hit;
          ctx.globalAlpha = lit * 0.24;
          ctx.fill();
          ctx.globalAlpha = lit;
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(p.x, p.y, r * 0.35, 0, Math.PI * 2);
          ctx.fill();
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
        if (
          ((showNames && isLit(node.id)) || strong || folder) &&
          p.x >= 0 &&
          p.x <= width &&
          p.y >= 0 &&
          p.y <= height
        ) {
          const title = rank === undefined || folder ? node.title : `#${rank} ${node.title}`;
          const short = title.length > 28 ? `${title.slice(0, 27)}…` : title;
          ctx.font = `${strong ? 600 : 500} 11px ${FONT}`;
          const half = ctx.measureText(short).width / 2 + 4;
          labels.push({
            id: node.id,
            text: short,
            x: Math.max(half, Math.min(width - half, p.x)),
            y: p.y + r + 19 > height ? p.y - r - 18 : p.y + r + 5,
            strong,
            width: half * 2,
            weight: (node.id === active ? 2000 : strong ? 1000 : folder ? 100 : 0) + node.radius,
            above: folder ? p.y - r - 18 : null,
          });
        }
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
  }, [edges, groups, spacing, hoverId, selectedDot, ranks, names, dark, still, redraw]);

  useEffect(() => {
    if (!focus || focus.tick === handledTick.current) return;
    handledTick.current = focus.tick;
    const node = sim.current.get(focus.id);
    if (!node) return;
    const { width, height } = box();
    following.current = false;
    const target = heat.current > COLD && spacing === DEFAULT_SPACING ? (node.home ?? node) : node;
    glide.current = centerOn(view.current ?? whole(), target, width, height, FOCUS_ZOOM);
    redraw();
  }, [focus, dots, spacing, redraw]);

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
      const reach = groups?.folders.has(node.id) ? Math.max(12, node.radius * k) : 12;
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
    if (held.nodeId && groups?.folders.has(held.nodeId)) setOpenId(held.nodeId);
    else onSelect(held.nodeId);
  };

  const hovered = hoverId ? model.byId.get(hoverId) : undefined;
  const hoveredFolder =
    hoverId && !groups?.opened.has(hoverId) ? groups?.folders.get(hoverId) : undefined;
  const openFolders = groups ? [...groups.opened.keys()].map((id) => groups.folders.get(id)!) : [];
  const closeFolder = (id: string) => setOpenId(tree?.byId.get(id)?.parent?.id ?? null);
  return (
    <div
      data-testid="memory-map"
      className="orbit-memory-map relative h-[clamp(23rem,57svh,35rem)] w-full overflow-hidden rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)]"
    >
      <canvas
        ref={canvasRef}
        aria-label={`Memory map of ${notesLabel(nodes.length)}${groups?.folders.size ? ` in ${groups.folders.size} ${groups.folders.size === 1 ? "folder" : "folders"}` : ""} and ${edges.length} ${edges.length === 1 ? "link" : "links"}`}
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
        {openFolders.length > 0 && (
          <nav
            aria-label="Open folders"
            className="pointer-events-auto -ml-1.5 flex w-full flex-wrap items-center gap-0.5"
          >
            <button type="button" className={CRUMB} onClick={() => setOpenId(null)}>
              All folders
            </button>
            {openFolders.map((folder, index) => (
              <Fragment key={folder.id}>
                <span aria-hidden="true">/</span>
                {index < openFolders.length - 1 ? (
                  <button type="button" className={CRUMB} onClick={() => setOpenId(folder.id)}>
                    {folder.name}
                  </button>
                ) : (
                  <>
                    <span className="max-w-48 truncate px-1.5 font-medium text-[var(--orbit-fg)]">
                      {folder.name}
                    </span>
                    <IconButton
                      label={`Close ${folder.name}`}
                      onClick={() => closeFolder(folder.id)}
                    >
                      <X aria-hidden="true" />
                    </IconButton>
                  </>
                )}
              </Fragment>
            ))}
          </nav>
        )}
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
              ? `${groups?.folders.size ? "Click a folder to open it" : "Drag a note"} · Right-drag to pan · Scroll to zoom`
              : "Add a note or import a file to start your map."}
          </span>
        )}
        {edges.some((edge) => edge.kind === "topic") && (
          <span className="flex items-center gap-1 text-amber-800 dark:text-amber-300">
            <span className="w-5 border-t" />
            Shared topic
          </span>
        )}
        {edges.some((edge) => edge.kind === "similar") && (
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

      {panel === "folders" && groups && (
        <div
          role="group"
          aria-label="Folders on the map"
          className={`${PANEL} max-h-[min(24rem,60%)] overflow-auto p-1.5`}
        >
          <FolderRows
            groups={groups}
            titles={model.byId}
            onFolder={({ id }) => (groups.opened.has(id) ? closeFolder(id) : setOpenId(id))}
            onNote={onSelect}
          />
        </div>
      )}

      {panel === "spacing" && (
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
          {tree && (
            <label className="flex cursor-pointer items-center justify-between">
              Group by folder
              <input
                type="checkbox"
                checked={grouped}
                onChange={(event) => {
                  setGrouped(event.target.checked);
                  localStorage.setItem(GROUP_KEY, event.target.checked ? "on" : "off");
                }}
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
        {groups && groups.folders.size > 0 && (
          <IconButton
            label="Folders on the map"
            aria-expanded={panel === "folders"}
            onClick={() => setPanel(panel === "folders" ? null : "folders")}
          >
            <Folder aria-hidden="true" />
          </IconButton>
        )}
        <IconButton
          label="Map spacing"
          aria-expanded={panel === "spacing"}
          onClick={() => setPanel(panel === "spacing" ? null : "spacing")}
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
