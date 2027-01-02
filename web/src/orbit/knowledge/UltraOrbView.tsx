import { landmarks } from "./graphLens";
import { useVoiceActions } from "../voice/voiceActions";
import { macDesktop } from "../../lib/macDefaults";
import {originalOrbShader,quietOrbShader} from "./orbShader";
import { Maximize, Minus, Plus, Sparkles } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { RagHit } from "../api";
import { IconButton } from "../ui";
import type { GraphKind, GraphModel, GraphNode } from "./brainModel";
import { KIND_LABEL } from "./brainModel";
import { placeLabels } from "./mapForces";
import { clusterPlaces, clusterRadius, drawClusterLines, drawStarClusters, drawIslandNames, FRONT, groupTone, islandPlaces, starClusters, type Point } from "./starClusters";
import { GroupKey } from "./GroupKey";
import { degrees } from "./forceLayout";
import { NAMED_DOTS, strongestLines, type Islands } from "./mapGroups";
import { bindProgram, createPlanet, createProgram, orbitViewMatrix, perspectiveMatrix, programLocations } from "./orbPlanet";
import moonFaceUrl from "./moon-face.jpg";

let moonImage: HTMLImageElement | null = null;
function loadMoonImage() {
  if (!moonImage) { moonImage = new Image(); moonImage.src = moonFaceUrl; }
  return moonImage;
}

export interface UltraOrbViewProps {
  readonly studioVariant?: "original"|"quiet";
  readonly onFirstFrame?: ()=>void;
  readonly onUnavailable?: () => void;
  readonly model: GraphModel;
  readonly filtered?:ReadonlySet<string>|null;
  readonly hiddenKinds: ReadonlySet<GraphKind>;
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly focus: { readonly id: string; readonly tick: number } | null;
  readonly panelOpen?: boolean;
  readonly ragHits?: ReadonlyArray<RagHit>;
  /** The open note, when the orb shows only this note and its links. */
  readonly center?: string | null;
  /** The colour number of each dot, and what each colour stands for. The flat map has the same colours. */
  readonly colors?: ReadonlyMap<string, number>;
  readonly colorNames?: ReadonlyArray<string>;
  /** Every note of a large library, folder by folder. */
  readonly islands?: Islands | null;
}
const NO_COLORS: ReadonlyMap<string, number> = new Map();
const NO_NAMES: ReadonlyArray<string> = [];

const KIND_RGB_DARK: Record<GraphKind, [number, number, number]> = {
  note: [0.37, 0.84, 0.96],
  fact: [1.0, 0.7, 0.22],
  source: [0.98, 0.65, 0.1],
  ghost: [0.65, 0.72, 0.82],
};

const KIND_RGB_LIGHT: Record<GraphKind, [number, number, number]> = {
  note: [0.18, 0.78, 0.98],
  fact: [1.0, 0.64, 0.16],
  source: [0.98, 0.52, 0.08],
  ghost: [0.58, 0.68, 0.8],
};

function seededUnit(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/** An orb with more lines draws only the lines of the note under the pointer or the open note. */
const QUIET_LINES = 60;
/** Above this count the overlay stops drawing details for every note. */
const DENSE_NODES = 350;
/** Seconds for the camera to cover 63% of the way to its target. */
const CAMERA_EASE = 0.09;
const CAMERA_REST = 0.0005;
const PICK_RADIUS = 18;
/** The strength of the core and the shell behind the notes. A calm background keeps the notes easy to read. */
const CALM = { core: 1, shell: 0.1 };

function pushSeg(out: number[], x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, g: number, b: number, a: number) {
  out.push(x1, y1, z1, r, g, b, a, x2, y2, z2, r, g, b, a);
}

function detectDarkMode(): boolean {
  if (typeof document === "undefined") return false;
  const root = document.documentElement;
  if (root.classList.contains("dark")) return true;
  if (root.classList.contains("light")) return false;
  const colorScheme = getComputedStyle(root).colorScheme;
  if (colorScheme === "light" || colorScheme === "dark") return colorScheme === "dark";
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/**
 * Zero-dependency WebGL Ultra Orb (lightweight GPU port of knoix/lib/orbSceneUltra.ts).
 * Animated filaments surround the interactive graph. Only real memory nodes
 * participate in picking, focus, and retrieval highlights.
 */
export function UltraOrbView({
  studioVariant="original",onFirstFrame,onUnavailable,
  model,
  filtered, hiddenKinds,
  selectedId,
  onSelect,
  focus,
  panelOpen = false,
  ragHits = [],
  center = null,
  colors = NO_COLORS,
  colorNames = NO_NAMES,
  islands = null,
}: UltraOrbViewProps) {
  const orbShader=studioVariant==="quiet"?quietOrbShader:originalOrbShader;
  const ready=useRef(onFirstFrame);
  const fallback = useRef(onUnavailable);
  const mountRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hoverInfo, setHoverInfo] = useState<{ id: string; title: string; kind: GraphKind } | null>(null);
  const [isDark, setIsDark] = useState(detectDarkMode);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const sync = () => setIsDark(detectDarkMode());
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(root, { attributes: true, attributeFilter: ["class", "style", "data-theme-id"] });
    return () => obs.disconnect();
  }, []);

  const visibleNodes = useMemo(
    () => model.nodes.filter((n) => !hiddenKinds.has(n.kind) && !filtered?.has(n.id)),
    [model, hiddenKinds,filtered],
  );
  const shownIds = useMemo(() => new Set(visibleNodes.map((n) => n.id)), [visibleNodes]);
  const visibleEdges = useMemo(
    () => model.edges.filter((e) => shownIds.has(e.from) && shownIds.has(e.to)),
    [model.edges, shownIds],
  );
  const ragRankMap = useMemo(() => {
    const map = new Map<string, number>();
    ragHits.forEach((h, i) => {
      if (!map.has(h.nodeId)) map.set(h.nodeId, i + 1);
    });
    return map;
  }, [ragHits]);

  const libraryScale = macDesktop ? Math.sqrt(1 + model.nodes.length / 32) : 1;
  // More open folders and notes give a larger orb. At the limit it fills the window.
  const growth = macDesktop ? Math.min(1.45, Math.sqrt(1 + model.nodes.length / 60)) : 1;
  const nearest = macDesktop ? 1 / libraryScale : 2;
  const dragRef = useRef<{ x: number; y: number; moved: number } | null>(null);
  const camRef = useRef({ theta: 0.4, phi: 0.14, dist: 6 / growth, targetTheta: 0.4, targetPhi: 0.14, targetDist: 6 / growth, mode: "growth" });
  useLayoutEffect(() => {
    if (camRef.current.mode === "growth") camRef.current.targetDist = 6 / growth;
  }, [growth]);
  function zoom(factor:number) {
    const cam = camRef.current;
    cam.mode = "manual";
    cam.targetDist = Math.max(nearest, Math.min(14, cam.targetDist * factor));
  }
  function fit() {
    camRef.current.mode = "fit";
    camRef.current.targetDist = 6;
    return "Showing the whole memory orb.";
  }
  function naturalSize() {
    camRef.current.mode = "growth";
    camRef.current.targetDist = 6 / growth;
    return "Orb size follows the number of nodes.";
  }
  useVoiceActions(macDesktop ? [
    {phrases:["fit memory orb","show whole orb"],run:fit},
    {phrases:["expand memory orb"],run:naturalSize},
    {phrases:["zoom memory in"],run:()=>{zoom(0.8);return "Zoomed in."}},
    {phrases:["zoom memory out"],run:()=>{zoom(1.25);return "Zoomed out."}},
  ] : []);
  const overlay = useRef<HTMLCanvasElement>(null);
  const orbiters = useRef<HTMLCanvasElement>(null);
  /** When each satellite first joined, so a new memory visibly arrives. */
  const satelliteSeen = useRef(new Map<string, number>());
  const obscured = useRef(panelOpen);
  const hover = useRef<string | null>(null);
  const selectedRef = useRef(selectedId);
  const ragRef = useRef(ragRankMap);
  const onSelectRef = useRef(onSelect);
  // Sync the latest props for the render loop after commit, not during render (React Compiler).
  useLayoutEffect(() => {
    obscured.current = panelOpen;
    selectedRef.current = selectedId;
    ragRef.current = ragRankMap;
    onSelectRef.current = onSelect;
  });

  const clusters = useMemo(
    () => macDesktop && model.nodes.length <= NAMED_DOTS ? new Map(starClusters(model, center, colors).map((cluster) => [cluster.id, cluster])) : null,
    [model, center, colors],
  );
  const strongest = useMemo(() => (clusters ? strongestLines(model.edges) : []), [clusters, model.edges]);
  const isles = useMemo(
    () => islands && macDesktop ? islandPlaces(islands, degrees(model.nodes.map(({ id }) => id), model.edges)) : null,
    [islands, model],
  );
  const nodePositions3D = useMemo(() => {
    if (isles) return isles.places;
    if(macDesktop)return model.nodes.length <= NAMED_DOTS ? clusterPlaces(model, center, colors, strongest) : landmarks(model);
    const map = new Map<string, [number, number, number]>();
    const count = Math.max(1, visibleNodes.length);
    visibleNodes.forEach((node, idx) => {
      const y = 1 - ((idx + 0.5) / count) * 2;
      const radY = Math.sqrt(Math.max(0, 1 - y * y));
      const golden = idx * 2.39996323;
      const r = node.kind === "fact" ? 1.38 : node.kind === "source" ? 1.78 : 1.58;
      map.set(node.id, [Math.cos(golden) * radY * r, y * r, Math.sin(golden) * radY * r]);
    });
    return map;
  }, [visibleNodes,model,center,colors,strongest,isles]);
  useEffect(() => {
    if (center !== null) Object.assign(camRef.current, { targetTheta: FRONT.theta, targetPhi: FRONT.phi });
  }, [center]);

  /** Finds the note under a point of the canvas. The render loop does not project notes that nobody points at. */
  const pickRef = useRef<(x: number, y: number) => Pick<GraphNode, "id" | "title" | "kind"> | null>(() => null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = mountRef.current;
    if (!canvas || !container) return;

    const gl = canvas.getContext("webgl", { alpha: true, antialias: true, premultipliedAlpha: true });
    if (!gl) return fallback.current?.();

    const lineProg = createProgram(
      gl,
      `attribute vec3 aPos;
       attribute vec4 aColor;
       uniform mat4 uProj;
       uniform mat4 uView;
       uniform float uRotY;
       varying vec4 vColor;
       void main() {
         float c = cos(uRotY), s = sin(uRotY);
         vec3 p = vec3(aPos.x * c - aPos.z * s, aPos.y, aPos.x * s + aPos.z * c);
         vColor = aColor;
         gl_Position = uProj * uView * vec4(p, 1.0);
       }`,
      `precision mediump float;
       varying vec4 vColor;
       void main() { gl_FragColor = vec4(vColor.rgb * vColor.a, vColor.a); }`,
    );

    const pointProg = createProgram(
      gl,
      `attribute vec3 aSeed;
       uniform mat4 uProj;
       uniform mat4 uView;
       uniform float uTime;
       uniform float uStrength;
       uniform float uDpr;
       uniform float uDark;
       varying float vAlpha;
       varying vec3 vTint;
       void main() {
         // Twist parallel strands around a sphere. A narrow range of latitudes
         // converges at each crest, giving the waves bright edges in perspective.
         float phase = uTime * 0.19;
         float lon = aSeed.x + phase * 0.42;
         float lat = aSeed.y;
         float noise = aSeed.z;
         float wave = sin(3.0 * lon + 3.2 * lat - phase) * 0.21
                    + cos(2.0 * lon - 4.0 * lat + phase * 0.81) * 0.16;
         float flow = lat + wave * cos(lat);
         float radius = 1.96 + 0.10 * sin(5.0 * lat + lon * 2.0 + phase) * cos(lat)
                      + 0.055 * cos(7.0 * flow - phase) + noise;
         vec3 p = radius * vec3(cos(flow) * cos(lon), sin(flow), cos(flow) * sin(lon));
         p.xy = mat2(0.91, 0.415, -0.415, 0.91) * p.xy;
         vec4 mv = uView * vec4(p, 1.0);
         float front = smoothstep(-1.3, 1.6, mv.z - uView[3].z);
         float crest = 0.5 + 0.5 * cos(10.0 * lat + 2.0 * lon - phase);
         float hue = smoothstep(-1.9, 1.9, mv.x - 0.42 * mv.y + wave);
         vec3 ice = mix(vec3(0.00,0.32,0.54), vec3(0.08,0.92,1.0), uDark);
         vec3 iris = mix(vec3(0.30,0.08,0.76), vec3(0.52,0.44,1.0), uDark);
         vTint = mix(ice, iris, hue);
         vTint = mix(vTint, vec3(0.80,0.66,1.0), smoothstep(0.65,1.0,hue)*crest*0.8);
         vTint += vec3(0.23) * crest * crest * uDark;
         vAlpha = (0.14 + 0.56 * front) * (0.35 + 0.65 * crest);
         float size = 1.65 + 0.96 * crest;
         if (noise > 0.1) {
           vAlpha = (0.14 + 0.35 * crest) * (1.0 - smoothstep(0.14, 2.4, noise));
           size = 1.0 + 2.6 * crest;
         }
         vAlpha *= uStrength;
         gl_PointSize = clamp(size * uDpr * 6.0 / max(2.0, -mv.z), 1.0, 5.0 * uDpr);
         gl_Position = uProj * mv;
       }`,
      `precision mediump float;
       varying float vAlpha;
       varying vec3 vTint;
       void main() {
         vec2 d = gl_PointCoord - vec2(0.5);
         float len = length(d);
         if (len > 0.5) discard;
         float falloff = 1.0 - smoothstep(0.07, 0.5, len);
         float a = vAlpha * falloff;
         gl_FragColor = vec4(vTint * a, a);
       }`,
    );

    const nodeProg = createProgram(
      gl,
      `attribute vec3 aPos;
       attribute vec4 aColor;
       attribute float aSize;
       uniform mat4 uProj;
       uniform mat4 uView;
       uniform float uRotY;
       uniform float uDpr;
       uniform mediump float uFlat;
       varying vec4 vColor;
       void main() {
         float c = cos(uRotY), s = sin(uRotY);
         vec3 p = vec3(aPos.x * c - aPos.z * s, aPos.y, aPos.x * s + aPos.z * c);
         vColor = aColor;
         vec4 mv = uView * vec4(p, 1.0);
         // On a map of islands, the dots at the back are faint.
         float front = (uView * vec4(p, 0.0)).z / length(p);
         vColor.a *= mix(1.0, mix(0.1, 1.0, smoothstep(-0.05, 0.4, front)), uFlat);
         gl_PointSize = aSize * uDpr;
         gl_Position = uProj * mv;
       }`,
      `precision mediump float;
       uniform float uDark;
       uniform float uFlat;
       varying vec4 vColor;
       void main() {
         vec2 d = gl_PointCoord - vec2(0.5);
         float len = length(d);
         if (len > 0.5) discard;
         if (uFlat > 0.5) {
           float disc = (1.0 - smoothstep(0.2, 0.32, len)) * vColor.a;
           gl_FragColor = vec4(vColor.rgb * disc, disc);
           return;
         }
         float core = 1.0 - smoothstep(0.13, 0.18, len);
         float ring = 1.0 - smoothstep(0.014, 0.075, abs(len - 0.275));
         float halo = 0.18 * (1.0 - smoothstep(0.18, 0.49, len));
         vec3 rgb = mix(vColor.rgb, vec3(1.0), core * uDark * 0.78);
         float a = max(core, max(halo, ring)) * vColor.a;
         gl_FragColor = vec4(rgb * a, a);
       }`,
    );

    const planet = createPlanet(gl, orbShader);

    if (!planet || !lineProg || !pointProg || !nodeProg) return fallback.current?.();

    // Knowledge connection lines
    const neighbors=new Map<string,Set<string>>();
    for(const {from,to} of visibleEdges){
      if(!neighbors.has(from))neighbors.set(from,new Set());
      if(!neighbors.has(to))neighbors.set(to,new Set());
      neighbors.get(from)!.add(to);neighbors.get(to)!.add(from);
    }
    const ink = overlay.current?.getContext("2d");
    const moving = orbiters.current?.getContext("2d");
    const crowded = visibleNodes.length > DENSE_NODES;
    const quiet = !!ink && visibleEdges.length > QUIET_LINES;
    const rest = strongest.filter(({ from, to }) => shownIds.has(from) && shownIds.has(to));
    const edgeDataList: number[] = [];
    const [er, eg, eb, ea]: [number, number, number, number] = isDark
      ? [0.45, 0.84, 0.98, 0.45]
      : [0.04, 0.4, 0.58, 0.52];
    for (const edge of visibleEdges) {
      if (clusters || quiet || (edge.topic && ink)) continue;
      const a = nodePositions3D.get(edge.from);
      const b = nodePositions3D.get(edge.to);
      if (a && b) {
        pushSeg(edgeDataList, a[0], a[1], a[2], b[0], b[1], b[2], er, eg, eb, ea);
      }
    }
    const edgeData = new Float32Array(edgeDataList);
    const edgeBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, edgeBuf);
    gl.bufferData(gl.ARRAY_BUFFER, edgeData, gl.STATIC_DRAW);

    // Static strand coordinates, animated entirely on the GPU.
    const rows = 124;
    const samples = 448;
    const seeds: number[] = [];
    for (let row = 0; row < rows; row++) {
      const latitude = Math.asin((row + 0.5) * 2 / rows - 1);
      const offset = seededUnit(row);
      for (let i = 0; i < samples; i++) {
        seeds.push((i + offset) * Math.PI * 2 / samples, latitude, 0);
      }
    }
    for (let i = 0; i < 1500; i++) {
      seeds.push(seededUnit(i) * Math.PI * 2, Math.asin(2 * seededUnit(i + 2000) - 1),
        0.11 + 2.2 * seededUnit(i + 4000) ** 3);
    }
    const pSeeds = new Float32Array(seeds);
    const pCount = seeds.length / 3;
    const pBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pBuf);
    gl.bufferData(gl.ARRAY_BUFFER, pSeeds, gl.STATIC_DRAW);

    const nodeBuf = gl.createBuffer();
    const nodeVerts = new Float32Array(visibleNodes.length * 8);
    let nodeKey: readonly unknown[] = [];

    const line = programLocations(gl, lineProg, ["uProj", "uView", "uRotY"], ["aPos", "aColor"]);
    const shell = programLocations(gl, pointProg, ["uProj", "uView", "uTime", "uStrength", "uDpr", "uDark"], ["aSeed"]);
    const marks = programLocations(gl, nodeProg, ["uProj", "uView", "uRotY", "uDpr", "uDark", "uFlat"], ["aPos", "aColor", "aSize"]);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    let rafId = 0;
    let disposed = false;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let lastFrame = 0;
    let lastTick = 0;
    let slowUntil = 0;
    let lastKey: readonly unknown[] = [];
    let t = 0;
    const render = (now: number) => {
      if (disposed) return;
      rafId = requestAnimationFrame(render);
      // Back off on slow GPUs instead of queuing more frames behind a click.
      if (lastTick && now-lastTick > 110) slowUntil=now+2000;
      lastTick=now;
      const cam = camRef.current;
      const dragging = !!dragRef.current;
      const settled = cam.theta === cam.targetTheta && cam.phi === cam.targetPhi && cam.dist === cam.targetDist;
      // Follow the pointer at the display rate. Ambient motion stays at a
      // steady 30fps; a covered orb eases to 15, a busy GPU to 20. Never
      // the old 4-8fps steps, which read as a broken, stuttering orb.
      const interval = dragging || !settled ? 0 : slowUntil>now ? 1000/20 : obscured.current ? 1000/15 : 1000/30;
      // The margin keeps a frame that arrives slightly early.
      if (now - lastFrame < interval - 4) return;
      const elapsed = Math.min(now - lastFrame, 80) / 1000;
      if (!motion.matches) t += elapsed;
      lastFrame = now;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.max(container.clientWidth, 1);
      const h = Math.max(container.clientHeight, 1);
      const pw = Math.round(w * dpr);
      const ph = Math.round(h * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }

      // The orb stays under the pointer during a drag. A zoom or a jump to a note eases, at the same speed on every display.
      const still = macDesktop && motion.matches;
      const easing = dragging || still ? 1 : 1 - Math.exp(-elapsed / CAMERA_EASE);
      const ease = (from: number, to: number) => Math.abs(to - from) < CAMERA_REST ? to : from + (to - from) * easing;
      cam.theta = ease(cam.theta, cam.targetTheta);
      cam.phi = ease(cam.phi, cam.targetPhi);
      cam.dist = ease(cam.dist, cam.targetDist);
      const active = selectedRef.current ?? (hover.current !== null && shownIds.has(hover.current) ? hover.current : null);
      const rag = ragRef.current;
      const key = [pw, ph, cam.theta, cam.phi, cam.dist, selectedRef.current, hover.current, rag.size ? rag : null];
      const changed = key.some((value, index) => value !== lastKey[index]);
      if (still && !changed) return;
      lastKey = key;

      gl.viewport(0, 0, pw, ph);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      const proj = perspectiveMatrix((50 * Math.PI) / 180, w / h, 0.1, 100);
      if (macDesktop) {
        proj[0] = proj[0]! * 6 / cam.dist;
        proj[5] = proj[5]! * 6 / cam.dist;
      }
      const distance = (macDesktop ? 6 : cam.dist) * Math.max(1, h / w);
      const view = orbitViewMatrix(cam.theta, cam.phi, distance);

      const uDarkVal = isDark ? 1.0 : 0.0;

      // Liquid core, behind the particle shell and memory markers.
      planet.draw({ projection: proj, view, distance, ink: !visibleNodes.length ? 0.95 : macDesktop ? CALM.core : 0.48, dark: isDark, seconds: t });

      // Prepare graph edges for the foreground pass.
      bindProgram(gl, lineProg);
      gl.uniformMatrix4fv(line.u.uProj!, false, proj);
      gl.uniformMatrix4fv(line.u.uView!, false, view);
      const aPos = line.a.aPos!;
      const aCol = line.a.aColor!;
      const rotLoc = line.u.uRotY!;

      const drawLines = (buf: WebGLBuffer | null, count: number, rotY: number) => {
        if (!buf || count === 0 || aPos < 0 || aCol < 0) return;
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.enableVertexAttribArray(aPos);
        gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 28, 0);
        gl.enableVertexAttribArray(aCol);
        gl.vertexAttribPointer(aCol, 4, gl.FLOAT, false, 28, 12);
        gl.uniform1f(rotLoc, rotY);
        gl.drawArrays(gl.LINES, 0, count);
        gl.disableVertexAttribArray(aPos);
        gl.disableVertexAttribArray(aCol);
      };

      // Keep the filaments behind the data, with less contrast in a populated graph.
      if (isDark) gl.blendFunc(gl.ONE, gl.ONE);
      bindProgram(gl, pointProg);
      gl.uniformMatrix4fv(shell.u.uProj!, false, proj);
      gl.uniformMatrix4fv(shell.u.uView!, false, view);
      gl.uniform1f(shell.u.uTime!, t);
      gl.uniform1f(shell.u.uStrength!, !visibleNodes.length ? 0.55 : macDesktop ? CALM.shell : 0.31);
      gl.uniform1f(shell.u.uDpr!, dpr);
      gl.uniform1f(shell.u.uDark!, uDarkVal);
      const pSeedLoc = shell.a.aSeed!;
      // No particle shell: the extra outer layer carried no information,
      // crossed the lines and names, and cost the frame rate. The core,
      // the notes and one thin orbit track are the whole picture.
      if (false && pSeedLoc >= 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, pBuf);
        gl.enableVertexAttribArray(pSeedLoc);
        gl.vertexAttribPointer(pSeedLoc, 3, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.POINTS, 0, pCount);
        gl.disableVertexAttribArray(pSeedLoc);
      }

      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      bindProgram(gl, lineProg);
      drawLines(edgeBuf, edgeData.length / 7, 0);
      const projectPlace = ([x, y, z]: Point) => {
        const depth = -(view[2]! * x + view[6]! * y + view[10]! * z + view[14]!);
        if (depth <= 0.1) return null;
        const vx = view[0]! * x + view[4]! * y + view[8]! * z + view[12]!;
        const vy = view[1]! * x + view[5]! * y + view[9]! * z + view[13]!;
        return { front: (view[2]! * x + view[6]! * y + view[10]! * z) / (Math.hypot(x, y, z) || 1), near: view[2]! * x + view[6]! * y + view[10]! * z > 0, sx: ((proj[0]! * vx) / depth * 0.5 + 0.5) * w, sy: (0.5 - (proj[5]! * vy) / depth * 0.5) * h };
      };
      const project = (node: GraphNode) => {
        const base = nodePositions3D.get(node.id);
        return base ? projectPlace(base) : null;
      };
      pickRef.current = (x, y) => {
        let best: GraphNode | null = null;
        let nearestDistance = clusters ? Infinity : PICK_RADIUS;
        for (const node of visibleNodes) {
          const point = project(node);
          let distance = point ? Math.hypot(point.sx - x, point.sy - y) : Infinity;
          const cluster = point && clusters?.get(node.id);
          if (cluster) {
            if (distance > Math.max(PICK_RADIUS, clusterRadius(cluster, point))) continue;
            // A cluster at the back never takes a click from one in front of it.
            if (!point.near) distance += w + h;
          }
          if (distance >= nearestDistance) continue;
          nearestDistance = distance;
          best = node;
        }
        return best;
      };

      // Upload the markers only when a highlight or the window size changes. The GPU moves them.
      const sel = selectedRef.current;
      const nextNodeKey = [w, h, sel, hover.current, rag.size ? rag : null];
      if (nextNodeKey.some((value, index) => value !== nodeKey[index])) {
        nodeKey = nextNodeKey;
        const palette = isDark ? KIND_RGB_DARK : KIND_RGB_LIGHT;
        const nodeSize = Math.max(6, Math.min(10, Math.min(w, h) / Math.sqrt(visibleNodes.length || 1) * 0.35));
        visibleNodes.forEach((node, index) => {
          const base = nodePositions3D.get(node.id);
          if (!base) return;
          const ragRank = rag.get(node.id);
          const isSel = node.id === sel;
          const alpha = macDesktop ? (node.kind === "ghost" ? 0.7 : 1) : sel && !isSel && !neighbors.get(sel)?.has(node.id) && !ragRank ? 0.16 : rag.size > 0 && !ragRank && !isSel ? 0.35 : node.kind === "ghost" ? 0.65 : 0.98;
          const size = isSel || node.id === hover.current ? 20 : ragRank ? 16 : nodeSize + Math.min(2, (neighbors.get(node.id)?.size ?? 0) * 0.5);
          nodeVerts.set([...base, ...(node.kind === "note" && groupTone(colors.get(node.id), isDark) || palette[node.kind]), alpha, size], index * 8);
        });
        gl.bindBuffer(gl.ARRAY_BUFFER, nodeBuf);
        gl.bufferData(gl.ARRAY_BUFFER, nodeVerts, gl.DYNAMIC_DRAW);
      }

      // Project the two-unit shell at the current camera distance and zoom.
      const shellRadius = h * proj[5]! / Math.sqrt(distance * distance - 4);
      const ringsVisible = shellRadius < Math.hypot(w, h) * 2;
      const begin = (layer: CanvasRenderingContext2D) => {
        if (layer.canvas.width !== pw || layer.canvas.height !== ph) {
          layer.canvas.width = pw;
          layer.canvas.height = ph;
        }
        layer.setTransform(dpr, 0, 0, dpr, 0, 0);
        layer.clearRect(0, 0, w, h);
        return { ctx: layer, view, radius: shellRadius, dark: isDark, inspecting: !!active || rag.size > 0 };
      };
      if (moving) {
        // One satellite per memory node, orbiting the Earth core. A new
        // node joins with a short arrival: it scales in on its orbit.
        // No hard cap: every 240 satellites fill one orbit layer, then a
        // new, larger layer begins outside it. Earth itself also grows
        // with the library, so the system scales as a whole.
        begin(moving);
        const PER_LAYER = 240;
        const seen = satelliteSeen.current;
        visibleNodes.forEach((node, index) => {
          const layer = Math.floor(index / PER_LAYER);
          let hash = 0;
          for (let i = 0; i < node.id.length; i++) hash = (hash * 31 + node.id.charCodeAt(i)) >>> 0;
          const seed = (hash % 10000) / 10000;
          const seed2 = ((hash >> 8) % 10000) / 10000;
          if (!seen.has(node.id)) seen.set(node.id, t);
          const arrival = Math.min(1, Math.max(0, (t - (seen.get(node.id) ?? t)) / 1.2));
          const easeArrival = 1 - (1 - arrival) ** 3;
          const orbitRadius = (node.kind === "fact" ? 2.3 : node.kind === "source" ? 2.9 : 2.6) + layer * 0.55 + seed2 * 0.42;
          const inclination = (seed - 0.5) * 1.1;
          const angle = seed * Math.PI * 2 + t * (0.035 + seed2 * 0.03) * (index % 2 ? 1 : -1);
          const px = Math.cos(angle) * orbitRadius;
          const py = Math.sin(angle) * Math.sin(inclination) * orbitRadius;
          const pz = Math.sin(angle) * Math.cos(inclination) * orbitRadius;
          const point = projectPlace([px, py, pz]);
          if (!point) return;
          const centreDist = Math.hypot(point.sx - w / 2, point.sy - h / 2);
          if (!point.near && centreDist < shellRadius * 0.94) return;
          const isActive = node.id === active;
          const body = (isActive ? 2.6 : 1.55) * easeArrival / (1 + layer * 0.18);
          if (body < 0.25) return;
          const palette = isDark ? KIND_RGB_DARK : KIND_RGB_LIGHT;
          const [r, g, b] = palette[node.kind];
          moving.save();
          moving.translate(point.sx, point.sy);
          moving.rotate(angle + Math.PI / 2);
          moving.globalAlpha = (point.near ? 0.95 : 0.45) * easeArrival;
          // Satellite icon, like the reference: panel grids and a body.
          moving.fillStyle = `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`;
          moving.fillRect(-body * 2.3, -body * 0.5, body * 1.4, body);
          moving.fillRect(body * 0.9, -body * 0.5, body * 1.4, body);
          moving.strokeStyle = "rgb(255 255 255 / 0.55)";
          moving.lineWidth = Math.max(0.5, body * 0.12);
          moving.strokeRect(-body * 2.3, -body * 0.5, body * 1.4, body);
          moving.strokeRect(body * 0.9, -body * 0.5, body * 1.4, body);
          moving.beginPath();
          moving.moveTo(-body * 1.6, -body * 0.5); moving.lineTo(-body * 1.6, body * 0.5);
          moving.moveTo(body * 1.6, -body * 0.5); moving.lineTo(body * 1.6, body * 0.5);
          moving.stroke();
          moving.fillStyle = "#f2f5fa";
          moving.fillRect(-body * 0.55, -body * 0.7, body * 1.1, body * 1.4);
          if (isActive) {
            moving.strokeStyle = moving.fillStyle;
            moving.beginPath();
            moving.arc(0, 0, body * 2.6, 0, Math.PI * 2);
            moving.stroke();
          }
          moving.restore();
        });
        // One moon, revolving slowly around Earth outside the satellite
        // layers. It hides behind Earth on the far side.
        const moonAngle = t * 0.07 + 1.2;
        const moonRadius = 3.65;
        // The moon's path: one thin fixed ellipse, faint behind Earth.
        moving.save();
        moving.lineWidth = 1;
        for (let i = 0; i < 160; i++) {
          const a0 = (i / 160) * Math.PI * 2;
          const a1 = ((i + 1) / 160) * Math.PI * 2;
          const p0 = projectPlace([Math.cos(a0) * moonRadius, Math.sin(a0) * Math.sin(0.32) * moonRadius, Math.sin(a0) * Math.cos(0.32) * moonRadius]);
          const p1 = projectPlace([Math.cos(a1) * moonRadius, Math.sin(a1) * Math.sin(0.32) * moonRadius, Math.sin(a1) * Math.cos(0.32) * moonRadius]);
          if (!p0 || !p1) continue;
          const behind = !p0.near && Math.hypot(p0.sx - w / 2, p0.sy - h / 2) < shellRadius * 0.98;
          moving.strokeStyle = behind ? "rgb(190 205 230 / 0.10)" : "rgb(190 205 230 / 0.38)";
          moving.setLineDash([2, 5]);
          moving.beginPath();
          moving.moveTo(p0.sx, p0.sy);
          moving.lineTo(p1.sx, p1.sy);
          moving.stroke();
        }
        moving.restore(); 
        const moonPoint = projectPlace([
          Math.cos(moonAngle) * moonRadius,
          Math.sin(moonAngle) * Math.sin(0.32) * moonRadius,
          Math.sin(moonAngle) * Math.cos(0.32) * moonRadius,
        ]);
        if (moonPoint) {
          const centreDist = Math.hypot(moonPoint.sx - w / 2, moonPoint.sy - h / 2);
          if (moonPoint.near || centreDist > shellRadius * 0.98) {
            const moonSize = Math.max(11, shellRadius * 0.085);
            moving.save();
            moving.globalAlpha = moonPoint.near ? 1 : 0.6;
            // Soft glow so the moon feels lit, not dead.
            const glow = moving.createRadialGradient(moonPoint.sx, moonPoint.sy, moonSize * 0.6, moonPoint.sx, moonPoint.sy, moonSize * 2.4);
            glow.addColorStop(0, "rgb(220 230 245 / 0.35)");
            glow.addColorStop(1, "rgb(220 230 245 / 0)");
            moving.fillStyle = glow;
            moving.beginPath();
            moving.arc(moonPoint.sx, moonPoint.sy, moonSize * 2.4, 0, Math.PI * 2);
            moving.fill();
            // Real moon face texture, clipped to the disc.
            moving.beginPath();
            moving.arc(moonPoint.sx, moonPoint.sy, moonSize, 0, Math.PI * 2);
            moving.clip();
            const face = loadMoonImage();
            if (face.complete && face.naturalWidth > 0) {
              moving.drawImage(face, moonPoint.sx - moonSize, moonPoint.sy - moonSize, moonSize * 2, moonSize * 2);
            } else {
              moving.fillStyle = "#d7dce4";
              moving.fillRect(moonPoint.sx - moonSize, moonPoint.sy - moonSize, moonSize * 2, moonSize * 2);
            }
            // Sunlight from upper right, shadow toward lower left.
            const shade = moving.createRadialGradient(
              moonPoint.sx + moonSize * 0.45, moonPoint.sy - moonSize * 0.45, moonSize * 0.2,
              moonPoint.sx, moonPoint.sy, moonSize * 1.25,
            );
            shade.addColorStop(0, "rgb(255 255 255 / 0.18)");
            shade.addColorStop(0.55, "rgb(0 0 0 / 0)");
            shade.addColorStop(1, "rgb(5 8 18 / 0.55)");
            moving.fillStyle = shade;
            moving.fillRect(moonPoint.sx - moonSize, moonPoint.sy - moonSize, moonSize * 2, moonSize * 2);
            moving.restore();
            moving.save();
            moving.globalAlpha = moonPoint.near ? 0.5 : 0.25;
            moving.strokeStyle = "rgb(230 238 250 / 0.8)";
            moving.lineWidth = 1;
            moving.beginPath();
            moving.arc(moonPoint.sx, moonPoint.sy, moonSize, 0, Math.PI * 2);
            moving.stroke();
            moving.restore();
          }
        }
      }
      if (ink && changed) {
        begin(ink);
        const accent = isDark ? "#c1b5ff" : "#6946b7";
        const points = new Map<string, { sx: number; sy: number; near: boolean; front: number }>();
        const drawn = !crowded ? visibleNodes
          : active ? visibleNodes.filter(({ id }) => id === active || neighbors.get(active)?.has(id)) : [];
        for (const node of drawn) {
          const point = project(node);
          if (point) points.set(node.id, point);
        }
        // No orbit-track coating around Earth. Satellites are the layer.
        if (clusters) drawClusterLines(ink, { rest, all: visibleEdges }, clusters, nodePositions3D, projectPlace, { dark: isDark, active });
        else for (const edge of quiet && !active ? [] : visibleEdges) {
          const lit = edge.from === active || edge.to === active;
          if (!lit && !edge.topic) continue;
          const a = points.get(edge.from), b = points.get(edge.to);
          if (!a || !b) continue;
          if (Math.max(a.sx,b.sx)<0 || Math.min(a.sx,b.sx)>w || Math.max(a.sy,b.sy)<0 || Math.min(a.sy,b.sy)>h) continue;
          if (!lit && quiet) continue;
          ink.beginPath();
          ink.setLineDash(edge.similarity ? [8, 4] : edge.topic ? [3, 4] : []);
          ink.strokeStyle = edge.similarity ? (isDark ? "#71f5dc" : "#007469") : edge.topic ? accent : isDark ? "#8edbff" : "#155db7";
          ink.globalAlpha = lit ? 0.95 : 0.54;
          ink.lineWidth = lit ? 2 : 1.35;
          ink.moveTo(a.sx,a.sy);
          ink.lineTo(b.sx,b.sy);
          ink.stroke();
        }
        ink.globalAlpha = 1;
        ink.setLineDash([]);
        if (active && !clusters) {
          for (const id of [active, ...(neighbors.get(active) ?? [])]) {
            const point = points.get(id);
            if (!point) continue;
            ink.beginPath();
            ink.arc(point.sx,point.sy,id === active ? 9 : 6,0,Math.PI*2);
            ink.strokeStyle = id === active ? (isDark ? "#fff" : "#164577") : accent;
            ink.lineWidth = id === active ? 1.5 : 1;
            ink.stroke();
          }
        }
        if (clusters) {
          const lit = new Set([...(active ? neighbors.get(active) ?? [] : []), ...rag.keys()]);
          drawStarClusters(ink, [...clusters.values()], points, { dark: isDark, active, lit });
        } else if (isles && !active) {
          drawIslandNames(ink, isles.islands, projectPlace, isDark);
        } else if (macDesktop && active) {
          ink.font = "500 11px -apple-system, BlinkMacSystemFont, sans-serif";
          ink.textAlign = "center";
          ink.textBaseline = "top";
          ink.lineJoin = "round";
          ink.lineWidth = 3;
          ink.strokeStyle = isDark ? "rgba(16,17,20,0.9)" : "rgba(255,255,255,0.9)";
          ink.fillStyle = isDark ? "#eceef1" : "#22272f";
          const labels = drawn.flatMap(({ id, title }) => {
            const point = points.get(id);
            const lit = id === active || (!!active && !!neighbors.get(active)?.has(id));
            if (!point || !(point.near || lit)) return [];
            const text = title.length > 28 ? `${title.slice(0, 27)}…` : title;
            const weight = id === active ? 2 : lit ? 1 : 0;
            return [{ text, x: point.sx, y: point.sy + 10, width: ink.measureText(text).width + 8, weight }];
          });
          for (const label of placeLabels(labels)) {
            ink.globalAlpha = active && !label.weight ? 0.45 : 1;
            ink.strokeText(label.text, label.x, label.y);
            ink.fillText(label.text, label.x, label.y);
          }
          ink.globalAlpha = 1;
        }
      }

      bindProgram(gl, nodeProg);
      gl.uniformMatrix4fv(marks.u.uProj!, false, proj);
      gl.uniformMatrix4fv(marks.u.uView!, false, view);
      gl.uniform1f(marks.u.uRotY!, 0);
      gl.uniform1f(marks.u.uDpr!, dpr);
      gl.uniform1f(marks.u.uDark!, uDarkVal);
      gl.uniform1f(marks.u.uFlat!, isles ? 1 : 0);
      const nPosLoc = marks.a.aPos!;
      const nColLoc = marks.a.aColor!;
      const nSizeLoc = marks.a.aSize!;
      if (!clusters && nPosLoc >= 0 && nColLoc >= 0 && nSizeLoc >= 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, nodeBuf);
        gl.enableVertexAttribArray(nPosLoc);
        gl.vertexAttribPointer(nPosLoc, 3, gl.FLOAT, false, 32, 0);
        gl.enableVertexAttribArray(nColLoc);
        gl.vertexAttribPointer(nColLoc, 4, gl.FLOAT, false, 32, 12);
        gl.enableVertexAttribArray(nSizeLoc);
        gl.vertexAttribPointer(nSizeLoc, 1, gl.FLOAT, false, 32, 28);
        gl.drawArrays(gl.POINTS, 0, visibleNodes.length);
        gl.disableVertexAttribArray(nPosLoc);
        gl.disableVertexAttribArray(nColLoc);
        gl.disableVertexAttribArray(nSizeLoc);
      }
      if(ready.current){ready.current();ready.current=undefined}
    };

    let inView = true;
    const onVisibility = () => {
      if (document.hidden || !inView) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      } else if (!disposed && !rafId) {
        rafId = requestAnimationFrame(render);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    const visibility = typeof IntersectionObserver === "undefined" ? null :
      new IntersectionObserver(([entry]) => {
        if (!entry || disposed) return;
        inView = entry.isIntersecting;
        onVisibility();
      });
    visibility?.observe(canvas);
    onVisibility();

    return () => {
      visibility?.disconnect();
      disposed = true;
      cancelAnimationFrame(rafId);
      document.removeEventListener("visibilitychange", onVisibility);
      planet.dispose();
      gl.deleteBuffer(edgeBuf);
      gl.deleteBuffer(pBuf);
      gl.deleteBuffer(nodeBuf);
      gl.deleteProgram(lineProg);
      gl.deleteProgram(pointProg);
      gl.deleteProgram(nodeProg);
    };
  }, [visibleNodes, visibleEdges, shownIds, nodePositions3D, isDark, orbShader, clusters, strongest, isles, colors]);

  useEffect(() => {
    if (!focus) return;
    const pos = nodePositions3D.get(focus.id);
    if (!pos) return;
    const [x, y, z] = pos;
    camRef.current.targetTheta = Math.atan2(x, z);
    camRef.current.targetPhi = Math.atan2(y, Math.hypot(x, z));
    if (!macDesktop) camRef.current.targetDist = 5.85;
  }, [focus, nodePositions3D]);


  const pickAt = (clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return rect ? pickRef.current(clientX - rect.left, clientY - rect.top) : null;
  };

  return (
    <div
      ref={mountRef}
      data-testid="ultra-orb-view"
      className="relative h-[clamp(22rem,62svh,52rem)] w-full overflow-hidden rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] orbit-memory-orb-stage"
      style={{ background: "radial-gradient(120% 120% at 50% 42%, #101a30 0%, #070b16 55%, #03050a 100%)" }}
    >
      <canvas
        ref={canvasRef}
        aria-label={`Ultra 3D orb memory graph of ${visibleNodes.length} ${visibleNodes.length === 1 ? "node" : "nodes"} and ${visibleEdges.length} ${visibleEdges.length === 1 ? "connection" : "connections"}`}
        className="block h-full w-full touch-none cursor-grab active:cursor-grabbing"
        onPointerLeave={() => {hover.current = null; setHoverInfo(null)}}
        onPointerDown={(e) => {
          hover.current = null;
          setHoverInfo(null);
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = { x: e.clientX, y: e.clientY, moved: 0 };
        }}
        onPointerMove={(e) => {
          const ds = dragRef.current;
          if (!ds) {
            const hit = pickAt(e.clientX, e.clientY);
            if ((hit?.id ?? null) === hover.current) return;
            hover.current = hit?.id ?? null;
            setHoverInfo(hit ? { id: hit.id, title: hit.title, kind: hit.kind } : null);
            return;
          }
          const dx = e.clientX - ds.x;
          const dy = e.clientY - ds.y;
          ds.x = e.clientX;
          ds.y = e.clientY;
          ds.moved += Math.hypot(dx, dy);
          const speed = 0.008 * (macDesktop ? Math.min(1, camRef.current.targetDist / 6) : 1);
          const pole = macDesktop ? Math.PI / 2 - 0.0001 : 1.35;
          camRef.current.targetTheta -= dx * speed;
          camRef.current.targetPhi = Math.max(-pole, Math.min(pole, camRef.current.targetPhi + dy * speed));
        }}
        onPointerUp={(e) => {
          const ds = dragRef.current;
          dragRef.current = null;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
          if (!ds || ds.moved > 5) return;
          const hit = pickAt(e.clientX, e.clientY);
          onSelectRef.current(hit ? hit.id : null);
        }}
        onWheel={(e) => {
          e.preventDefault();
          const factor = e.deltaY > 0 ? 1.09 : 0.92;
          zoom(factor);
        }}
      />

      {macDesktop && <canvas aria-hidden="true" ref={orbiters} className="pointer-events-none absolute inset-0 h-full w-full" />}
      {macDesktop && <canvas aria-hidden="true" ref={overlay} className="pointer-events-none absolute inset-0 h-full w-full" />}
      <div className="orbit-memory-hint pointer-events-none absolute bottom-3 left-3 flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
          {model.nodes.length ? "Drag to rotate · Scroll to zoom · Click a note to read it" : "Add a note or import a file to start your map."}
        </span>
        {colors.size > 0 && <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]"><GroupKey names={colorNames} /></span>}
        {!colors.size && visibleEdges.some(e=>e.topic && !e.similarity) && <span className="flex items-center gap-1 text-xs text-violet-700 dark:text-violet-300"><span className={`w-5 border-t-2 ${clusters ? "" : "border-dashed"}`}/>Shared topic</span>}
        {!colors.size && visibleEdges.some(e=>e.similarity) && <span className="flex items-center gap-1 text-xs text-teal-700 dark:text-teal-300"><span className={`w-5 border-t-2 ${clusters ? "" : "border-dashed"}`}/>Similar meaning</span>}
        {ragHits.length > 0 ? (
          <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[length:var(--orbit-text-caption)] font-medium text-sky-700 backdrop-blur-md dark:text-sky-300">
            <Sparkles className="size-3" />
            {ragHits.length} {ragHits.length === 1 ? "match" : "matches"} highlighted
          </span>
        ) : null}
      </div>

      {hoverInfo ? (
        <div className="pointer-events-none absolute bottom-14 left-3 rounded-[var(--orbit-radius-sm)] border border-[var(--orbit-border)] bg-[var(--orbit-float-bg)] px-2.5 py-1 text-[length:var(--orbit-text-caption)] backdrop-blur-md">
          <span className="font-medium text-[var(--orbit-fg)]">{hoverInfo.title}</span>
          <span className="ml-2 text-[var(--orbit-fg-3)]">{KIND_LABEL[hoverInfo.kind]}</span>
        </div>
      ) : null}

      <div className="absolute right-3 bottom-3 flex items-center gap-0.5 rounded-full border border-[var(--orbit-border)] bg-[var(--orbit-float-bg)] p-1 shadow-[var(--orbit-shadow-sm)] backdrop-blur-md">
        {macDesktop && <>
          <button type="button" className="px-2 text-xs tabular-nums" title="Scale with library size" onClick={naturalSize}>Auto ×{growth.toFixed(2)}</button>
          <button type="button" className="px-2 text-xs" onClick={fit}>Fit all</button>
        </>}
        <IconButton
          label="Zoom in"
          onClick={() => {
            zoom(0.8);
          }}
        >
          <Plus aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Zoom out"
          onClick={() => {
            zoom(1.25);
          }}
        >
          <Minus aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Reset orb view"
          onClick={() => {
            camRef.current.targetTheta = FRONT.theta;
            camRef.current.targetPhi = FRONT.phi;
            naturalSize();
          }}
        >
          <Maximize aria-hidden="true" />
        </IconButton>
      </div>
    </div>
  );
}
