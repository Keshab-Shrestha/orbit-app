import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useTheme } from "../../hooks/useTheme";
import { macDesktop } from "../../lib/macDefaults";
import { dotAt, drawWeb, NAMES_ZOOM, type WebSpots } from "./drawWeb";
import { panBy, zoomAt, type Transform } from "./forceLayout";
import { MapControls, type NameMode } from "./MapControls";
import { DEFAULT_SPACING, type Spacing } from "./mapForces";
import { litWith } from "./webModel";
import { useWebPlaces } from "./useWebPlaces";
import { nextDim, useWebView, type WebDim, type WebProps } from "./useWebView";

export interface MemoryWebProps extends WebProps {
  readonly grouped: boolean;
  readonly onGrouped: ((grouped: boolean) => void) | undefined;
}

/** What the view follows. Null means that the owner moved the view. */
type Aim = { readonly kind: "whole" } | { readonly kind: "folder" | "note"; readonly dot: number } | null;

const DRAG_THRESHOLD = 4;
/** The clear space around the web. The Memory tools need more space at the right when they show their names. */
const EDGE = { top: 36, side: 56, bottom: 72 };
const TOOLS = { width: 165, least: 560 };
const CLOSEST = 4;
const GLIDE = 0.2;
const FOLLOW = 0.3;

/** The width of the space for the web, divided by its height. */
export function windowShape(element: HTMLElement | null): number {
  const { clientWidth = 0, clientHeight = 0 } = element ?? {};
  const tools = macDesktop && clientWidth > TOOLS.least ? TOOLS.width : EDGE.side;
  return Math.max(1, clientWidth - EDGE.side - tools) / Math.max(1, clientHeight - EDGE.top - EDGE.bottom);
}

const part = (sorted: Float32Array, share: number) => sorted[Math.floor((sorted.length - 1) * share)] ?? 0;

/** The view that shows these dots. A few far dots do not make the others small. */
function fitDots(places: Float32Array, dots: ReadonlyArray<number>, cut: number, box: { left: number; top: number; width: number; height: number }): Transform {
  const xs = Float32Array.from(dots, (i) => places[2 * i]!).sort();
  const ys = Float32Array.from(dots, (i) => places[2 * i + 1]!).sort();
  const [x0, x1, y0, y1] = [part(xs, cut), part(xs, 1 - cut), part(ys, cut), part(ys, 1 - cut)];
  const k = Math.min(CLOSEST, box.width / Math.max(60, x1 - x0), box.height / Math.max(60, y1 - y0));
  return { k, x: box.left + box.width / 2 - ((x0 + x1) / 2) * k, y: box.top + box.height / 2 - ((y0 + y1) / 2) * k };
}

/**
 * Every note of a large library as one web. Related notes gather around the named star of their folder.
 * It draws only while something moves.
 */
export function MemoryWeb({
  model, tree, courses, filtered, hiddenKinds, selectedId, onSelect, openId, onOpen, ragHits, grouped, onGrouped,
}: MemoryWebProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [names, setNames] = useState<NameMode>("auto");
  const [showTopics, setShowTopics] = useState(true);
  const [spacing, setSpacing] = useState<Spacing>(DEFAULT_SPACING);
  // Only a reason to draw again. The class on the page tells which theme it shows.
  const { resolvedTheme } = useTheme();
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");

  const { web, titles, isGhost, isHidden, shownDots, ranks, selected, opened, active, light, hovered, hover, press, hint, inWords } = useWebView(
    { model, tree, courses, filtered, hiddenKinds, selectedId, onSelect, openId, onOpen, ragHits },
    showTopics,
  );

  const view = useRef<Transform | null>(null);
  const aim = useRef<Aim>({ kind: "whole" });
  const whole = useRef<{ key: string; view: Transform }>({ key: "", view: { x: 0, y: 0, k: 1 } });
  const dim = useRef<WebDim>({ now: 0, light: null, active: -1 });
  const spots = useRef<WebSpots | null>(null);
  const drag = useRef<{ readonly pointerId: number; readonly dot: number; x: number; y: number; moved: number } | null>(null);
  const frame = useRef(0);
  const paint = useRef<() => void>(() => {});
  const redraw = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(() => paint.current());
  }, []);
  const measure = useCallback(() => windowShape(canvasRef.current), []);
  const motion = useWebPlaces(web, spacing, still, redraw, measure);

  const room = () => {
    const width = canvasRef.current?.clientWidth || 1;
    const height = canvasRef.current?.clientHeight || 1;
    const right = macDesktop && selected < 0 && width > TOOLS.least ? TOOLS.width : EDGE.side;
    return { left: EDGE.side, top: EDGE.top, width: Math.max(1, width - EDGE.side - right), height: Math.max(1, height - EDGE.top - EDGE.bottom) };
  };
  const wholeView = (): Transform => {
    const box = room();
    const key = `${motion.current.version} ${shownDots.length} ${box.width} ${box.height}`;
    if (whole.current.key !== key) whole.current = { key, view: fitDots(motion.current.goal, shownDots, shownDots.length > 200 ? 0.001 : 0, box) };
    return whole.current.view;
  };
  const folderView = (star: number): Transform => {
    const { own } = litWith(web, star);
    const dots = shownDots.filter((i) => own[i]);
    const box = room();
    // Space for the names at the edge.
    const inner = { left: box.left + box.width * 0.06, top: box.top + 12, width: box.width * 0.88, height: box.height - 24 };
    return fitDots(motion.current.goal, dots.length ? dots : [star], 0.02, inner);
  };
  const folder = useRef<{ key: string; view: Transform } | null>(null);
  const around = useRef<{ key: string; view: Transform } | null>(null);
  /** Where the view moves to. */
  const target = (): Transform | null => {
    const to = aim.current;
    if (!to) return null;
    if (to.kind === "whole") return wholeView();
    const box = room();
    const star = to.kind === "folder" ? to.dot : web.home[to.dot]!;
    const key = `${star} ${motion.current.version} ${shownDots.length} ${box.width} ${box.height}`;
    if (star >= 0 && folder.current?.key !== key) folder.current = { key, view: folderView(star) };
    if (to.kind === "folder") return folder.current!.view;
    const x = motion.current.goal[2 * to.dot]!;
    const y = motion.current.goal[2 * to.dot + 1]!;
    const isIn = (at: Transform) =>
      Math.abs(x * at.k + at.x - box.left - box.width / 2) <= box.width / 2 && Math.abs(y * at.k + at.y - box.top - box.height / 2) <= box.height / 2;
    // The note and its links in the same folder show together. Links to other folders can be far away.
    if (around.current?.key !== `${to.dot} ${key}`) {
      const { lit } = litWith(web, to.dot);
      const dots = shownDots.filter((i) => i < web.notes && lit[i] && web.home[i] === web.home[to.dot]);
      const inner = { left: box.left + box.width * 0.12, top: box.top + box.height * 0.1, width: box.width * 0.76, height: box.height * 0.8 };
      const near = fitDots(motion.current.goal, dots.length ? dots : [to.dot], 0, inner);
      const k = Math.max(NAMES_ZOOM, near.k);
      around.current = {
        key: `${to.dot} ${key}`,
        view: k === near.k && isIn(near) ? near : { k, x: box.left + box.width / 2 - x * k, y: box.top + box.height / 2 - y * k },
      };
    }
    return around.current!.view;
  };

  useEffect(() => {
    aim.current = selected >= 0 ? { kind: "note", dot: selected } : opened >= 0 ? { kind: "folder", dot: opened } : { kind: "whole" };
    redraw();
  }, [selected, opened, redraw]);

  useLayoutEffect(() => {
    paint.current = () => {
      frame.current = 0;
      const canvas = canvasRef.current;
      const ink = canvas?.getContext("2d");
      if (!canvas || !ink || !motion.current.goal.length) return;
      const width = canvas.clientWidth || 1;
      const height = canvas.clientHeight || 1;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }
      const { shown, goal } = motion.current;
      let isMoving = false;
      for (let i = 0; i < goal.length; i++) {
        const gap = goal[i]! - shown[i]!;
        if (Math.abs(gap) < 0.3) shown[i] = goal[i]!;
        else {
          shown[i]! += gap * FOLLOW;
          isMoving = true;
        }
      }
      const from = view.current ?? target() ?? wholeView();
      const to = target();
      const hasArrived = !to || still || (Math.abs(to.x - from.x) + Math.abs(to.y - from.y) < 0.5 && Math.abs(to.k / from.k - 1) < 0.002);
      const now = !to ? from : hasArrived ? to : { x: from.x + (to.x - from.x) * GLIDE, y: from.y + (to.y - from.y) * GLIDE, k: from.k + (to.k - from.k) * GLIDE };
      view.current = now;

      const faded = nextDim(dim.current, light, active, still);
      dim.current = faded;
      ink.setTransform(dpr, 0, 0, dpr, 0, 0);
      ink.clearRect(0, 0, width, height);
      spots.current = drawWeb(ink, {
        web, places: shown, titles, isHidden, isGhost, view: now, wholeZoom: wholeView().k, width, height,
        dark: document.documentElement.classList.contains("dark"),
        ink: getComputedStyle(canvas).color,
        light: faded.light, dim: faded.now, active: faded.active, selected, ranks, showsFound: showTopics, names,
      });
      const isBusy = isMoving || !hasArrived || !faded.isDone;
      canvas.dataset.settled = String(!isBusy && motion.current.isDone);
      if (isBusy) redraw();
    };
    redraw();
  }, [web, titles, isHidden, isGhost, shownDots, light, active, selected, opened, ranks, showTopics, names, resolvedTheme, still, motion, redraw]);

  // React adds passive wheel listeners. This one must stop the page from scrolling.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (!view.current) return;
      const rect = canvas.getBoundingClientRect();
      const step = Math.max(-0.3, Math.min(0.3, -event.deltaY * (event.ctrlKey ? 0.01 : 0.002)));
      aim.current = null;
      view.current = zoomAt(view.current, event.clientX - rect.left, event.clientY - rect.top, Math.exp(step));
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
    if (!view.current) return;
    aim.current = null;
    view.current = zoomAt(view.current, room().left + room().width / 2, room().top + room().height / 2, factor);
    redraw();
  };
  const fit = () => {
    aim.current = { kind: "whole" };
    redraw();
  };

  const hit = (clientX: number, clientY: number): number => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || !view.current || !spots.current) return -1;
    return dotAt(web, shownDots, spots.current, view.current, wholeView().k, clientX - rect.left, clientY - rect.top);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const held = drag.current;
    if (!held) return hover(hit(event.clientX, event.clientY));
    if (held.pointerId !== event.pointerId) return;
    const [dx, dy] = [event.clientX - held.x, event.clientY - held.y];
    held.x = event.clientX;
    held.y = event.clientY;
    held.moved += Math.hypot(dx, dy);
    if (held.moved <= DRAG_THRESHOLD || !view.current) return;
    aim.current = null;
    view.current = panBy(view.current, dx, dy);
    redraw();
  };
  const endDrag = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const held = drag.current;
    if (!held || held.pointerId !== event.pointerId) return;
    drag.current = null;
    if (event.type !== "pointerup" || event.button !== 0 || held.moved > DRAG_THRESHOLD) return;
    press(held.dot);
  };

  return (
    <div
      data-testid="memory-map"
      className="orbit-memory-map relative h-[clamp(23rem,57svh,35rem)] w-full overflow-hidden rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)]"
    >
      <canvas
        ref={canvasRef}
        aria-label={`Memory map of ${inWords}`}
        className={`block h-full w-full touch-none text-foreground active:cursor-grabbing ${hovered >= 0 ? "cursor-pointer" : "cursor-grab"}`}
        onContextMenu={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          if (drag.current || (event.button !== 0 && event.button !== 2)) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          hover(hovered);
          drag.current = { pointerId: event.pointerId, dot: hit(event.clientX, event.clientY), x: event.clientX, y: event.clientY, moved: 0 };
        }}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onPointerLeave={() => hover(-1, true)}
      />
      <div className="orbit-memory-hint pointer-events-none absolute bottom-3 left-3 flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
        {hint("Point at a star to see its links · Scroll to zoom")}
      </div>
      <MapControls
        zoom={zoom}
        fit={fit}
        spacing={spacing}
        onSpacing={setSpacing}
        grouped={grouped}
        onGrouped={onGrouped}
        hasTopics
        showTopics={showTopics}
        onShowTopics={setShowTopics}
        names={names}
        onNames={setNames}
      />
    </div>
  );
}
