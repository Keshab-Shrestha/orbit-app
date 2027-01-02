import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useTheme } from "../../hooks/useTheme";
import { dotAt, drawWeb, NAMES_ZOOM, type WebSpots } from "./drawWeb";
import { MapControls, type NameMode } from "./MapControls";
import { DEFAULT_SPACING, type Spacing } from "./mapForces";
import { drawMemoryTracks } from "./memoryRings";
import { windowShape, type MemoryWebProps } from "./MemoryWeb";
import { createPlanet, orbitViewMatrix, perspectiveMatrix } from "./orbPlanet";
import { originalOrbShader } from "./orbShader";
import { FRONT } from "./starClusters";
import { useWebPlaces } from "./useWebPlaces";
import { nextDim, useWebView, type WebDim } from "./useWebView";
import { globe, orbWeb, type Globe, type OrbWeb } from "./webOrb";

interface MemoryOrbProps extends MemoryWebProps {
  /** A panel covers a part of the orb. The slow motion of the planet then uses less of the processor. */
  readonly panelOpen: boolean;
  readonly onUnavailable: () => void;
}
interface Camera {
  readonly theta: number;
  readonly phi: number;
  readonly zoom: number;
}
/** What the camera follows. Null means that the owner moved the orb. */
type Aim = { readonly kind: "whole" } | { readonly kind: "front" } | { readonly kind: "folder" | "note"; readonly dot: number } | null;

const DRAG_THRESHOLD = 4;
const FIELD = (50 * Math.PI) / 180;
const DISTANCE = 6;
/** The radius of the ball with the notes. The rings and the glow use a shell with the radius 2. */
const BALL = 1.95;
const SHELL = 2;
const PLANET_INK = 1;
/** Nearer than this, the planet fills the window. It then fades, so that it does not colour the page. */
const FULL_PLANET = 1.35;
const POLE = Math.PI / 2 - 0.0001;
const ZOOM = { least: 0.45, most: 9 };
/** Seconds for the camera to cover 63% of the way to its target. */
const CAMERA_EASE = 0.11;
const FOLLOW = 0.3;
/** The part of the window that an open folder fills. */
const FOLDER_FILL = 0.42;
/** Milliseconds between two views of the slow motion. Steady rates only:
 * 30fps ambient, 15 covered, 20 on a busy GPU. The old 125/250ms steps
 * (8/4fps) read as stutter, not calm. */
const PACE = { normal: 1000 / 30, covered: 1000 / 15, slow: 1000 / 20 };
/** A frame that takes longer than this shows that the GPU is busy. */
const SLOW_FRAME = 110;

/** More notes give a larger orb. From about 7,500 notes the orb fills the window. */
export const orbSize = (notes: number): number => Math.max(0.85, Math.min(1.35, 0.9 * (notes / 1000) ** 0.2));

const FRONT_POINT = [Math.cos(FRONT.phi) * Math.sin(FRONT.theta), Math.sin(FRONT.phi), Math.cos(FRONT.phi) * Math.cos(FRONT.theta)] as const;
/** The same direction, on the short way around from another one. */
const nearTurn = (to: number, from: number) => from + Math.atan2(Math.sin(to - from), Math.cos(to - from));

const fitCanvas = (canvas: HTMLCanvasElement, width: number, height: number) => {
  if (canvas.width === width && canvas.height === height) return;
  canvas.width = width;
  canvas.height = height;
};

/**
 * The same web as the 2D map, on a planet: every note from the start, around the named star of its folder.
 * The web draws only when it changes. The planet moves slowly behind it.
 */
export function MemoryOrb({
  model, tree, courses, filtered, hiddenKinds, selectedId, onSelect, openId, onOpen, ragHits, grouped, onGrouped, panelOpen, onUnavailable,
}: MemoryOrbProps) {
  const planetRef = useRef<HTMLCanvasElement>(null);
  const moonsRef = useRef<HTMLCanvasElement>(null);
  const inkRef = useRef<HTMLCanvasElement>(null);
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
  const size = orbSize(web.notes);

  const camera = useRef<Camera>({ ...FRONT, zoom: size });
  const aim = useRef<Aim>({ kind: "whole" });
  const dim = useRef<WebDim>({ now: 0, light: null, active: -1 });
  const spots = useRef<WebSpots | null>(null);
  const ball = useRef<Globe | null>(null);
  /** The places on the ball that show now, and the ones that they move to. */
  const places = useRef<{ version: number; shown: Float32Array; goal: OrbWeb }>({ version: -1, shown: new Float32Array(), goal: { places: new Float32Array(), scale: 1 } });
  const drag = useRef<{ readonly pointerId: number; readonly dot: number; x: number; y: number; moved: number } | null>(null);
  const isDirty = useRef(true);
  const redraw = useCallback(() => {
    isDirty.current = true;
  }, []);
  const measure = useCallback(() => windowShape(planetRef.current), []);
  const motion = useWebPlaces(web, spacing, still, redraw, measure);

  /** The pixels for one radian at the front of the ball. */
  const pixels = (zoom: number): number => {
    const { clientWidth = 1, clientHeight = 1 } = planetRef.current ?? {};
    const distance = DISTANCE * Math.max(1, clientHeight / (clientWidth || 1));
    return (((clientHeight || 1) / 2 / Math.tan(FIELD / 2)) * zoom * BALL) / (distance - BALL);
  };
  /** The zoom of the flat map that shows the dots in the same size. */
  const flatZoom = (zoom: number) => pixels(zoom) * places.current.goal.scale;

  const target = (): Camera | null => {
    const to = aim.current;
    if (!to) return null;
    if (to.kind === "whole") return { ...camera.current, zoom: size };
    if (to.kind === "front") return { theta: nearTurn(FRONT.theta, camera.current.theta), phi: FRONT.phi, zoom: size };
    const { goal } = places.current;
    const [x, y, z] = [0, 1, 2].map((k) => goal.places[3 * to.dot + k] ?? 0) as [number, number, number];
    const turned = { theta: nearTurn(Math.atan2(x, z), camera.current.theta), phi: Math.atan2(y, Math.hypot(x, z)) };
    if (to.kind === "note") return { ...turned, zoom: Math.max(camera.current.zoom, Math.min(ZOOM.most, (size * NAMES_ZOOM * 1.05) / flatZoom(size))) };
    const gaps = shownDots
      .filter((i) => web.home[i] === to.dot)
      .map((i) => Math.acos(Math.max(-1, Math.min(1, x * goal.places[3 * i]! + y * goal.places[3 * i + 1]! + z * goal.places[3 * i + 2]!))))
      .sort((a, b) => a - b);
    const reach = Math.max(0.05, gaps[Math.floor((gaps.length - 1) * 0.97)] ?? 0);
    const { clientWidth = 1, clientHeight = 1 } = planetRef.current ?? {};
    const zoom = (size * Math.min(clientWidth, clientHeight) * FOLDER_FILL) / (pixels(size) * Math.sin(Math.min(1.2, reach)));
    return { ...turned, zoom: Math.max(size, Math.min(ZOOM.most, zoom)) };
  };

  useEffect(() => {
    aim.current = selected >= 0 ? { kind: "note", dot: selected } : opened >= 0 ? { kind: "folder", dot: opened } : { kind: "whole" };
    isDirty.current = true;
  }, [selected, opened, size]);

  /** Moves everything one step. It returns false when nothing moves. */
  const step = useRef<(seconds: number) => boolean>(() => false);
  /** Draws the web, with the camera of this frame. */
  const paint = useRef<(view: Float32Array, projection: Float32Array, distance: number, width: number, height: number) => void>(() => {});
  useLayoutEffect(() => {
    step.current = (seconds) => {
      const now = places.current;
      if (now.version !== motion.current.version && motion.current.goal.length === 2 * web.ids.length) {
        now.version = motion.current.version;
        now.goal = orbWeb(web, motion.current.goal, FRONT_POINT);
        if (still || now.shown.length !== now.goal.places.length) now.shown = now.goal.places.slice();
      }
      let isMoving = false;
      const goal = now.goal.places;
      for (let i = 0; i < goal.length && i < now.shown.length; i++) {
        const gap = goal[i]! - now.shown[i]!;
        if (Math.abs(gap) < 0.0004) now.shown[i] = goal[i]!;
        else {
          now.shown[i]! += gap * FOLLOW;
          isMoving = true;
        }
      }
      const from = camera.current;
      const to = goal.length ? target() : null;
      if (to) {
        const hasArrived = still || (Math.abs(to.theta - from.theta) + Math.abs(to.phi - from.phi) < 0.0006 && Math.abs(to.zoom / from.zoom - 1) < 0.0015);
        const part = 1 - Math.exp(-seconds / CAMERA_EASE);
        const ease = (a: number, b: number) => a + (b - a) * part;
        camera.current = hasArrived ? to : { theta: ease(from.theta, to.theta), phi: ease(from.phi, to.phi), zoom: ease(from.zoom, to.zoom) };
        if (!hasArrived) isMoving = true;
      }
      const faded = nextDim(dim.current, light, active, still);
      dim.current = faded;
      return isMoving || !faded.isDone;
    };
    paint.current = (view, projection, distance, width, height) => {
      const canvas = inkRef.current;
      const ink = canvas?.getContext("2d");
      const { shown } = places.current;
      if (!canvas || !ink || shown.length !== 3 * web.ids.length) return;
      ball.current = globe(shown, { view, projection, width, height, distance, radius: BALL });
      const faded = dim.current;
      spots.current = drawWeb(ink, {
        web, places: ball.current, titles, isHidden, isGhost, view: { x: 0, y: 0, k: flatZoom(camera.current.zoom) }, wholeZoom: flatZoom(size), width, height,
        dark: document.documentElement.classList.contains("dark"),
        ink: getComputedStyle(canvas).color,
        light: faded.light, dim: faded.now, active: faded.active, selected, ranks, showsFound: showTopics, names,
      });
    };
    isDirty.current = true;
  }, [web, titles, isHidden, isGhost, shownDots, light, active, selected, opened, ranks, showTopics, names, resolvedTheme, still, motion, size]);

  const isCovered = useRef(panelOpen);
  const fallback = useRef(onUnavailable);
  useLayoutEffect(() => {
    isCovered.current = panelOpen;
    fallback.current = onUnavailable;
  });

  useEffect(() => {
    const canvas = planetRef.current;
    const inkCanvas = inkRef.current;
    const moonCanvas = moonsRef.current;
    const ink = inkCanvas?.getContext("2d");
    const moons = moonCanvas?.getContext("2d");
    const gl = canvas?.getContext("webgl", { alpha: true, antialias: false, premultipliedAlpha: true });
    const planet = gl && createPlanet(gl, originalOrbShader);
    if (!canvas || !inkCanvas || !moonCanvas || !ink || !moons || !gl || !planet) return fallback.current();
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    let frame = 0;
    let lastTick = 0;
    let lastSlow = 0;
    let slowUntil = 0;
    let seconds = 0;
    const render = (now: number) => {
      frame = requestAnimationFrame(render);
      const elapsed = Math.min(80, now - lastTick) / 1000;
      // Back off on slow GPUs instead of queuing more frames behind a click.
      if (lastTick && now - lastTick > SLOW_FRAME) slowUntil = now + 2000;
      lastTick = now;
      const isMoving = step.current(elapsed);
      const changed = isMoving || isDirty.current;
      const pace = slowUntil > now ? PACE.slow : isCovered.current ? PACE.covered : PACE.normal;
      // The margin keeps a frame that arrives slightly early.
      const isDue = !still && now - lastSlow >= pace - 4;
      if (!changed && !isDue) return;
      if (!still) seconds += Math.min(now - lastSlow, 250) / 1000;
      lastSlow = now;
      // The frame after the last move draws the final places.
      isDirty.current = isMoving;

      const width = canvas.clientWidth || 1;
      const height = canvas.clientHeight || 1;
      const { theta, phi, zoom } = camera.current;
      const distance = DISTANCE * Math.max(1, height / width);
      const view = orbitViewMatrix(theta, phi, distance);
      const projection = perspectiveMatrix(FIELD, width / height, 0.1, 100);
      projection[0]! *= zoom;
      projection[5]! *= zoom;
      const dark = document.documentElement.classList.contains("dark");
      const radius = (height * projection[5]!) / Math.sqrt(distance * distance - SHELL * SHELL);
      const hasRings = radius < Math.hypot(width, height) * 2;
      const inspecting = dim.current.now > 0.5;

      // The planet is soft, so it needs no more pixels than this.
      fitCanvas(canvas, width, height);
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      planet.draw({ projection, view, distance, ink: PLANET_INK * Math.min(1, FULL_PLANET / zoom) ** 1.5, dark, seconds });

      const start = (layer: CanvasRenderingContext2D, most: number) => {
        const dpr = Math.min(window.devicePixelRatio || 1, most);
        fitCanvas(layer.canvas, Math.round(width * dpr), Math.round(height * dpr));
        layer.setTransform(dpr, 0, 0, dpr, 0, 0);
        layer.clearRect(0, 0, width, height);
        if (hasRings) layer.translate(width / 2, height / 2);
        return { ctx: layer, view, radius, dark, inspecting };
      };
      // No moons/dust layer: decoration outside the orb that carried no
      // information and made the ambient frame rate obvious. Clear once.
      start(moons, 1.5);
      if (!changed) return;
      const tracks = start(ink, 2);
      if (hasRings) {
        drawMemoryTracks(tracks);
        ink.translate(-width / 2, -height / 2);
      }
      paint.current(view, projection, distance, width, height);
      inkCanvas.dataset.settled = String(!isMoving && motion.current.isDone);
    };

    let isInView = true;
    const onVisibility = () => {
      cancelAnimationFrame(frame);
      frame = document.hidden || !isInView ? 0 : requestAnimationFrame(render);
    };
    const visibility = new IntersectionObserver(([entry]) => {
      isInView = entry?.isIntersecting ?? true;
      onVisibility();
    });
    // React adds passive wheel listeners. This one must stop the page from scrolling.
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const amount = Math.max(-0.3, Math.min(0.3, -event.deltaY * (event.ctrlKey ? 0.01 : 0.002)));
      aim.current = null;
      camera.current = { ...camera.current, zoom: Math.max(ZOOM.least, Math.min(ZOOM.most, camera.current.zoom * Math.exp(amount))) };
      redraw();
    };
    const resize = new ResizeObserver(redraw);
    document.addEventListener("visibilitychange", onVisibility);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    visibility.observe(canvas);
    resize.observe(canvas);
    onVisibility();
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("wheel", onWheel);
      visibility.disconnect();
      resize.disconnect();
      planet.dispose();
    };
  }, [still, redraw, motion]);

  const zoom = (factor: number) => {
    aim.current = null;
    camera.current = { ...camera.current, zoom: Math.max(ZOOM.least, Math.min(ZOOM.most, camera.current.zoom * factor)) };
    redraw();
  };
  const fit = () => {
    aim.current = { kind: "front" };
    redraw();
  };

  const hit = (clientX: number, clientY: number): number => {
    const rect = planetRef.current?.getBoundingClientRect();
    const front = ball.current?.front;
    if (!rect || !spots.current || !front) return -1;
    const facing = shownDots.filter((i) => front[i]! > 0.2);
    const at = { x: 0, y: 0, k: flatZoom(camera.current.zoom) };
    return dotAt(web, facing, spots.current, at, flatZoom(size), clientX - rect.left, clientY - rect.top);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const held = drag.current;
    if (!held) return hover(hit(event.clientX, event.clientY));
    if (held.pointerId !== event.pointerId) return;
    const [dx, dy] = [event.clientX - held.x, event.clientY - held.y];
    held.x = event.clientX;
    held.y = event.clientY;
    held.moved += Math.hypot(dx, dy);
    if (held.moved <= DRAG_THRESHOLD) return;
    aim.current = null;
    // The ball stays under the pointer.
    const { theta, phi, zoom: near } = camera.current;
    const turn = 1 / pixels(near);
    camera.current = { theta: theta - (dx * turn) / Math.max(0.3, Math.cos(phi)), phi: Math.max(-POLE, Math.min(POLE, phi + dy * turn)), zoom: near };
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
      data-testid="memory-orb"
      className="orbit-memory-orb-stage relative h-[clamp(22rem,62svh,52rem)] w-full overflow-hidden rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)]"
    >
      <canvas
        ref={planetRef}
        aria-label={`Memory orb of ${inWords}`}
        className={`block h-full w-full touch-none active:cursor-grabbing ${hovered >= 0 ? "cursor-pointer" : "cursor-grab"}`}
        onPointerDown={(event) => {
          if (drag.current || event.button !== 0) return;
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
      <canvas aria-hidden="true" ref={moonsRef} className="pointer-events-none absolute inset-0 h-full w-full" />
      <canvas aria-hidden="true" ref={inkRef} className="pointer-events-none absolute inset-0 h-full w-full text-foreground" />
      <div className="orbit-memory-hint pointer-events-none absolute bottom-3 left-1 flex min-h-9 max-w-[calc(100%-8px)] rounded-lg bg-background/70 px-2 flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
        {hint("Point at a star to see its links · Drag to turn · Scroll to zoom")}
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
