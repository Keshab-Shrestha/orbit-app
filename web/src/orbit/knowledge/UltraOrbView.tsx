import { drawMemoryRings } from "./memoryRings";
import { landmarks } from "./graphLens";
import { useVoiceActions } from "../voice/voiceActions";
import { macDesktop } from "../../lib/macDefaults";
import {originalOrbShader,quietOrbShader} from "./orbShader";
import { Maximize, Minus, Plus, Sparkles } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { RagHit } from "../api";
import { IconButton } from "../ui";
import type { GraphKind, GraphModel } from "./brainModel";
import { KIND_LABEL } from "./brainModel";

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
}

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

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

// React Compiler treats any `use*` call inside a component as a hook, so WebGL's
// useProgram is called from outside the component.
function bindProgram(gl: WebGLRenderingContext, program: WebGLProgram | null): void {
  gl.useProgram(program);
}

function createProgram(gl: WebGLRenderingContext, vsSrc: string, fsSrc: string): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

function perspectiveMatrix(fovRad: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovRad / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function orbitViewMatrix(theta: number, phi: number, dist: number): Float32Array {
  const cx = dist * Math.cos(phi) * Math.sin(theta);
  const cy = dist * Math.sin(phi);
  const cz = dist * Math.cos(phi) * Math.cos(theta);
  const zLen = Math.hypot(cx, cy, cz) || 1;
  const zx = cx / zLen, zy = cy / zLen, zz = cz / zLen;
  let xx = zz, xy = 0, xz = -zx;
  const xLen = Math.hypot(xx, xy, xz) || 1;
  xx /= xLen; xz /= xLen;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * cx + xy * cy + xz * cz),
    -(yx * cx + yy * cy + yz * cz),
    -(zx * cx + zy * cy + zz * cz),
    1,
  ]);
}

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
  const growth = Math.min(1.1, libraryScale);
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

  const nodePositions3D = useMemo(() => {
    if(macDesktop)return landmarks(model);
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
  }, [visibleNodes,model]);

  const screenNodesRef = useRef<Array<{ id: string; title: string; kind: GraphKind; sx: number; sy: number; depth: number }>>([]);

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
       varying vec4 vColor;
       void main() {
         float c = cos(uRotY), s = sin(uRotY);
         vec3 p = vec3(aPos.x * c - aPos.z * s, aPos.y, aPos.x * s + aPos.z * c);
         vColor = aColor;
         vec4 mv = uView * vec4(p, 1.0);
         gl_PointSize = aSize * uDpr;
         gl_Position = uProj * mv;
       }`,
      `precision mediump float;
       uniform float uDark;
       varying vec4 vColor;
       void main() {
         vec2 d = gl_PointCoord - vec2(0.5);
         float len = length(d);
         if (len > 0.5) discard;
         float core = 1.0 - smoothstep(0.13, 0.18, len);
         float ring = 1.0 - smoothstep(0.014, 0.075, abs(len - 0.275));
         float halo = 0.18 * (1.0 - smoothstep(0.18, 0.49, len));
         vec3 rgb = mix(vColor.rgb, vec3(1.0), core * uDark * 0.78);
         float a = max(core, max(halo, ring)) * vColor.a;
         gl_FragColor = vec4(rgb * a, a);
       }`,
    );

    const haloProg = createProgram(
      gl,
      `attribute vec2 aQuad;
       uniform mat4 uProj;
       uniform float uDist;
       varying vec2 vUv;
       void main() {
         vUv = aQuad;
         vec4 mv = vec4(aQuad * 2.75, -uDist, 1.0);
         gl_Position = uProj * mv;
       }`,
      orbShader,
    );

    if (!haloProg || !lineProg || !pointProg || !nodeProg) return fallback.current?.();

    const haloData = new Float32Array([
      -1, -1, 1, -1, -1, 1,
      -1, 1, 1, -1, 1, 1,
    ]);
    const haloBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, haloBuf);
    gl.bufferData(gl.ARRAY_BUFFER, haloData, gl.STATIC_DRAW);

    // Knowledge connection lines
    const neighbors=new Map<string,Set<string>>();
    for(const {from,to} of visibleEdges){
      if(!neighbors.has(from))neighbors.set(from,new Set());
      if(!neighbors.has(to))neighbors.set(to,new Set());
      neighbors.get(from)!.add(to);neighbors.get(to)!.add(from);
    }
    const ink = overlay.current?.getContext("2d");
    const dense = !!ink && visibleNodes.length > 350 && visibleEdges.length > 1000;
    const edgeDataList: number[] = [];
    const [er, eg, eb, ea]: [number, number, number, number] = isDark
      ? [0.45, 0.84, 0.98, 0.45]
      : [0.04, 0.4, 0.58, 0.52];
    for (const edge of visibleEdges) {
      if (edge.topic && ink) continue;
      const a = nodePositions3D.get(edge.from);
      const b = nodePositions3D.get(edge.to);
      if (a && b) {
        pushSeg(edgeDataList, a[0], a[1], a[2], b[0], b[1], b[2], er, eg, eb, ea);
      }
    }
    const baseVertices = edgeDataList.length / 7;
    // Keep the overview in one static buffer. The active note still gets
    // the full dashed overlay, including its off-axis neighbors.
    if (dense) {
      const alpha = Math.max(0.035, 0.19 * Math.sqrt(1000 / visibleEdges.length));
      for (const edge of visibleEdges) {
        if (!edge.topic) continue;
        const a = nodePositions3D.get(edge.from);
        const b = nodePositions3D.get(edge.to);
        if (!a || !b) continue;
        const rgb = edge.similarity
          ? (isDark ? [0.44, 0.96, 0.86] : [0, 0.45, 0.41])
          : (isDark ? [0.76, 0.71, 1] : [0.41, 0.27, 0.72]);
        pushSeg(edgeDataList, ...a, ...b, rgb[0]!, rgb[1]!, rgb[2]!, alpha);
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

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    let rafId = 0;
    let disposed = false;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let lastFrame = 0;
    let lastTick = 0;
    let slowUntil = 0;
    let lastKey = "";
    let lastRanks: typeof ragRankMap | undefined;
    let t = 0;

    const render = (now: number) => {
      if (disposed) return;
      rafId = requestAnimationFrame(render);
      // Back off on slow GPUs instead of queuing more frames behind a click.
      if (lastTick && now-lastTick > 110) slowUntil=now+2000;
      lastTick=now;
      const interval=macDesktop ? (slowUntil>now ? 250 : obscured.current ? 125 : 1000/32) : 1000/32;
      if (now - lastFrame < interval && !dragRef.current) return;
      if (!motion.matches) t += Math.min(now - lastFrame, 80) / 1000;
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

      // Smooth orbit damping
      const cam = camRef.current;
      const still = macDesktop && motion.matches;
      const easing = still ? 1 : macDesktop && interval > 50 ? 0.5 : 0.12;
      cam.theta += (cam.targetTheta - cam.theta) * easing;
      cam.phi += (cam.targetPhi - cam.phi) * easing;
      cam.dist += (cam.targetDist - cam.dist) * easing;
      if (still) {
        const key = JSON.stringify([pw,ph,cam.theta,cam.phi,cam.dist,selectedRef.current,hover.current]);
        const ranks=ragRef.current;
        if(key===lastKey && (lastRanks===ranks || (!ranks.size && !lastRanks?.size)))return;
        lastKey=key;
        lastRanks=ranks;
      } else lastKey="";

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
      bindProgram(gl, haloProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(haloProg, "uProj"), false, proj);
      gl.uniformMatrix4fv(gl.getUniformLocation(haloProg, "uView"), false, view);
      gl.uniform1f(gl.getUniformLocation(haloProg, "uInk"), visibleNodes.length ? 0.48 : 0.95);
      gl.uniform1f(gl.getUniformLocation(haloProg, "uDist"), distance);
      gl.uniform1f(gl.getUniformLocation(haloProg, "uDark"), uDarkVal);
      gl.uniform1f(gl.getUniformLocation(haloProg, "uTime"), t);
      const hQuadLoc = gl.getAttribLocation(haloProg, "aQuad");
      if (hQuadLoc >= 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, haloBuf);
        gl.enableVertexAttribArray(hQuadLoc);
        gl.vertexAttribPointer(hQuadLoc, 2, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        gl.disableVertexAttribArray(hQuadLoc);
      }

      // Prepare graph edges for the foreground pass.
      bindProgram(gl, lineProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(lineProg, "uProj"), false, proj);
      gl.uniformMatrix4fv(gl.getUniformLocation(lineProg, "uView"), false, view);
      const aPos = gl.getAttribLocation(lineProg, "aPos");
      const aCol = gl.getAttribLocation(lineProg, "aColor");
      const rotLoc = gl.getUniformLocation(lineProg, "uRotY");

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
      gl.uniformMatrix4fv(gl.getUniformLocation(pointProg, "uProj"), false, proj);
      gl.uniformMatrix4fv(gl.getUniformLocation(pointProg, "uView"), false, view);
      gl.uniform1f(gl.getUniformLocation(pointProg, "uTime"), t);
      gl.uniform1f(gl.getUniformLocation(pointProg, "uStrength"), visibleNodes.length ? 0.31 : 0.55);
      gl.uniform1f(gl.getUniformLocation(pointProg, "uDpr"), dpr);
      gl.uniform1f(gl.getUniformLocation(pointProg, "uDark"), uDarkVal);
      const pSeedLoc = gl.getAttribLocation(pointProg, "aSeed");
      if (pSeedLoc >= 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, pBuf);
        gl.enableVertexAttribArray(pSeedLoc);
        gl.vertexAttribPointer(pSeedLoc, 3, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.POINTS, 0, pCount);
        gl.disableVertexAttribArray(pSeedLoc);
      }

      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      bindProgram(gl, lineProg);
      const active = selectedRef.current ?? hover.current;
      drawLines(edgeBuf, dense && (active || cam.dist < 4) ? baseVertices : edgeData.length / 7, 0);
      // Keep memory targets stationary while the surface flows.
      const rotY = 0;
      const cosR = Math.cos(rotY);
      const sinR = Math.sin(rotY);
      const sel = selectedRef.current;
      const rag = ragRef.current;
      const palette = isDark ? KIND_RGB_DARK : KIND_RGB_LIGHT;

      const nodeVerts: number[] = [];
      const projected: Array<{ id: string; title: string; kind: GraphKind; sx: number; sy: number; depth: number }> = [];

      const nodeSize = Math.max(6, Math.min(10, Math.min(w, h) / Math.sqrt(visibleNodes.length || 1) * 0.35));
      for (const node of visibleNodes) {
        const base = nodePositions3D.get(node.id);
        if (!base) continue;
        const [bx, by, bz] = base;
        const [r, g, b] = palette[node.kind];
        const ragRank = rag.get(node.id);
        const isSel = node.id === sel;
        const alpha = macDesktop ? (node.kind === "ghost" ? 0.7 : 1) : sel && !isSel && !neighbors.get(sel)?.has(node.id) && !ragRank ? 0.16 : rag.size > 0 && !ragRank && !isSel ? 0.35 : node.kind === "ghost" ? 0.65 : 0.98;
        const emphasized = isSel || node.id === hover.current;
        const size = emphasized ? 20 : ragRank ? 16 : nodeSize + Math.min(2, (neighbors.get(node.id)?.size ?? 0) * 0.5);
        nodeVerts.push(bx, by, bz, r, g, b, alpha, size);

        // Project to 2D for hit testing
        const rx = bx * cosR - bz * sinR;
        const rz = bx * sinR + bz * cosR;
        const vx = view[0]! * rx + view[4]! * by + view[8]! * rz + view[12]!;
        const vy = view[1]! * rx + view[5]! * by + view[9]! * rz + view[13]!;
        const vz = view[2]! * rx + view[6]! * by + view[10]! * rz + view[14]!;
        const pwClip = -vz;
        if (pwClip > 0.1) {
          const ndcX = (proj[0]! * vx) / pwClip;
          const ndcY = (proj[5]! * vy) / pwClip;
          projected.push({
            id: node.id,
            title: node.title,
            kind: node.kind,
            sx: (ndcX * 0.5 + 0.5) * w,
            sy: (1 - (ndcY * 0.5 + 0.5)) * h,
            depth: vz,
          });
        }
      }
      screenNodesRef.current = projected;
      if (ink) {
        if (ink.canvas.width !== pw || ink.canvas.height !== ph) {
          ink.canvas.width = pw;
          ink.canvas.height = ph;
        }
        ink.setTransform(dpr, 0, 0, dpr, 0, 0);
        ink.clearRect(0, 0, w, h);
        const points = new Map(projected.map(p => [p.id, p]));
        const accent = isDark ? "#c1b5ff" : "#6946b7";
        // Project the two-unit shell at the current camera distance and zoom.
        const shellRadius = h * proj[5]! / Math.sqrt(distance * distance - 4);
        if (shellRadius < Math.hypot(w, h) * 2) {
          ink.save();
          ink.translate(w / 2, h / 2);
          drawMemoryRings(ink, view, shellRadius, t, isDark, !!active || rag.size > 0);
          ink.restore();
          // Keep the decorative tracks clear of selectable node centers.
          ink.save();
          ink.globalCompositeOperation = "destination-out";
          ink.fillStyle = "#000";
          ink.beginPath();
          for (const [index, point] of projected.entries()) {
            if (index && index % 128 === 0) {
              ink.fill();
              ink.beginPath();
            }
            ink.moveTo(point.sx + 5, point.sy);
            ink.arc(point.sx, point.sy, 5, 0, Math.PI * 2);
          }
          ink.fill();
          ink.restore();
        }
        for (const edge of dense && !active ? [] : visibleEdges) {
          const lit = edge.from === active || edge.to === active;
          if (!lit && !edge.topic) continue;
          const a = points.get(edge.from), b = points.get(edge.to);
          if (!a || !b) continue;
          if (Math.max(a.sx,b.sx)<0 || Math.min(a.sx,b.sx)>w || Math.max(a.sy,b.sy)<0 || Math.min(a.sy,b.sy)>h) continue;
          if (!lit && visibleNodes.length > 350 && (active || cam.dist < 4)) continue;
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
        if (active) {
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
      }

      bindProgram(gl, nodeProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(nodeProg, "uProj"), false, proj);
      gl.uniformMatrix4fv(gl.getUniformLocation(nodeProg, "uView"), false, view);
      gl.uniform1f(gl.getUniformLocation(nodeProg, "uRotY"), rotY);
      gl.uniform1f(gl.getUniformLocation(nodeProg, "uDpr"), dpr);
      gl.uniform1f(gl.getUniformLocation(nodeProg, "uDark"), uDarkVal);
      const nPosLoc = gl.getAttribLocation(nodeProg, "aPos");
      const nColLoc = gl.getAttribLocation(nodeProg, "aColor");
      const nSizeLoc = gl.getAttribLocation(nodeProg, "aSize");
      if (nPosLoc >= 0 && nColLoc >= 0 && nSizeLoc >= 0) {
        const f32 = new Float32Array(nodeVerts);
        gl.bindBuffer(gl.ARRAY_BUFFER, nodeBuf);
        gl.bufferData(gl.ARRAY_BUFFER, f32, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(nPosLoc);
        gl.vertexAttribPointer(nPosLoc, 3, gl.FLOAT, false, 32, 0);
        gl.enableVertexAttribArray(nColLoc);
        gl.vertexAttribPointer(nColLoc, 4, gl.FLOAT, false, 32, 12);
        gl.enableVertexAttribArray(nSizeLoc);
        gl.vertexAttribPointer(nSizeLoc, 1, gl.FLOAT, false, 32, 28);
        gl.drawArrays(gl.POINTS, 0, f32.length / 8);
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
      gl.deleteBuffer(haloBuf);
      gl.deleteBuffer(edgeBuf);
      gl.deleteBuffer(pBuf);
      gl.deleteBuffer(nodeBuf);
      gl.deleteProgram(haloProg);
      gl.deleteProgram(lineProg);
      gl.deleteProgram(pointProg);
      gl.deleteProgram(nodeProg);
    };
  }, [visibleNodes, visibleEdges, nodePositions3D, isDark,orbShader]);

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
    if (!rect) return null;
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    let best: (typeof screenNodesRef.current)[number] | null = null;
    let bestDist = 18;
    for (const item of screenNodesRef.current) {
      const d = Math.hypot(item.sx - sx, item.sy - sy);
      if (d < bestDist) {
        bestDist = d;
        best = item;
      }
    }
    return best;
  };

  return (
    <div
      ref={mountRef}
      data-testid="ultra-orb-view"
      className="relative h-[clamp(22rem,62svh,52rem)] w-full overflow-hidden rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] orbit-memory-orb-stage"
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

      {macDesktop && <canvas aria-hidden="true" ref={overlay} className="pointer-events-none absolute inset-0 h-full w-full" />}
      <div className="orbit-memory-hint pointer-events-none absolute bottom-3 left-3 flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
          {model.nodes.length ? "Drag to rotate · Scroll to zoom · Select a node" : "Add a note or import a file to start your map."}
        </span>
        {visibleEdges.some(e=>e.topic && !e.similarity) && <span className="flex items-center gap-1 text-xs text-violet-700 dark:text-violet-300"><span className="w-5 border-t-2 border-dashed"/>Shared topic</span>}
        {visibleEdges.some(e=>e.similarity) && <span className="flex items-center gap-1 text-xs text-teal-700 dark:text-teal-300"><span className="w-5 border-t-2 border-dashed"/>Similar meaning</span>}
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
            camRef.current.targetTheta = 0.4;
            camRef.current.targetPhi = 0.14;
            naturalSize();
          }}
        >
          <Maximize aria-hidden="true" />
        </IconButton>
      </div>
    </div>
  );
}
