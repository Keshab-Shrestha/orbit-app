import { useEffect, useRef } from "react";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { stationLight } from "./station";
import "./orbitSky.css";

// A tilted gas giant, or the station of a bot in the same place. Distances are expressed in planet radii, in the ring plane.
function paint(canvas: HTMLCanvasElement, dark: boolean, isStation: boolean) {
  const ctx = canvas.getContext("2d");
  if (!ctx || !canvas.clientWidth || !canvas.clientHeight) return;
  const w = canvas.width = Math.ceil(canvas.clientWidth / 2);
  const h = canvas.height = Math.ceil(canvas.clientHeight / 2);
  const style = getComputedStyle(canvas);
  const center = parseFloat(style.getPropertyValue("--planet-x")) / 100;
  const radius = Math.min(w * .13, h * .215);
  // Resolve CSS colors (including OKLCH custom themes) in the canvas color space.
  ctx.fillStyle = style.color;
  ctx.fillRect(0, 0, 1, 1);
  ctx.fillStyle = style.borderTopColor;
  ctx.fillRect(1, 0, 1, 1);
  const palette = ctx.getImageData(0, 0, 2, 1).data;
  const image = ctx.createImageData(w, h);
  let seed = 418;
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const tilt = -Math.PI / 9;
  const c = Math.cos(tilt);
  const s = Math.sin(tilt);
  for (let row = 0; row < h; row++) {
    for (let col = 0; col < w; col++) {
      const dx = (col - w * center) / radius;
      const dy = (row - h * .41) / radius;
      const x = dx * c + dy * s;
      const y = dy * c - dx * s;
      const r = Math.hypot(x, y);
      const ring = Math.hypot(x, y / .28);
      let light = random() < (isStation ? .0016 : .003) ? .2 + random() * .62 : 0;
      let warm = false;
      if (isStation) {
        const hit = stationLight(dx, dy);
        if (hit) ({ light, isWarm: warm } = hit);
      } else if (r <= 1) {
        const z = Math.sqrt(1 - r * r);
        const lat = y - .28 * z;
        const bands = .78 + .11 * Math.sin(lat * 25) + .07 * Math.sin(lat * 97 + Math.sin(x * 7));
        const sun = Math.max(0, .57 * x - .79 * y + .19 * z);
        light = .045 + bands * sun + .32 * r ** 24;
        if (lat < 0 && lat > -.105 && x < 0) light *= .45;
      } else if (r < 1.15) {
        light += .18 * Math.exp(-(r - 1) * 26);
      }
      // The far edge disappears behind the globe. Leave a gap between the belts.
      if (!isStation && (r > 1 || y > 0) && ring > 1.22 && ring < 2.23) {
        if (ring < 1.78 || ring > 1.85) {
          warm = ring < 1.78;
          const ice = .72 + .13 * Math.sin(ring * 62) + .12 * Math.cos(ring * 154);
          light = ice * (warm ? 1 : .62) * (x < -.6 && y > 0 ? .56 : 1);
        }
      }
      const grain = random();
      if (light < grain * .72) continue;
      const i = (row * w + col) * 4;
      const tint = warm ? 4 : 0;
      const shine = Math.min(1, light) * (dark ? .65 : .25);
      for (let channel = 0; channel < 3; channel++) {
        const base = palette[tint + channel]!;
        image.data[i + channel] = base + (255 - base) * shine;
      }
      image.data[i + 3] = Math.min(255, 85 + 180 * light);
    }
  }
  ctx.putImageData(image, 0, 0);
  return { ctx, image, palette, dark };
}

type Scene = NonNullable<ReturnType<typeof paint>>;
type Wave = { x: number; y: number; start: number };
const duration = 860;
const reach = 96; // Half-resolution pixels, about 384 CSS pixels across.
const margin = reach + 14;

// Sample the undisturbed image so every pixel returns to its original position.
function ripple(scene: Scene, output: ImageData, wave: Wave, age: number) {
  const { image, palette, dark } = scene;
  const { width, height, data } = image;
  const radius = reach * (1 - (1 - age) ** 2);
  const fade = 1 - age ** 1.5;
  const extent = Math.ceil(radius + 12);
  for (let y = Math.max(0, wave.y - extent); y <= Math.min(height - 1, wave.y + extent); y++) {
    const dy = y - wave.y;
    for (let x = Math.max(0, wave.x - extent); x <= Math.min(width - 1, wave.x + extent); x++) {
      const dx = x - wave.x;
      const distance = Math.sqrt(dx * dx + dy * dy);
      const delta = distance - radius;
      if (Math.abs(delta) >= 12) continue;
      const envelope = (1 - Math.abs(delta) / 12) ** 2 * fade;
      const shift = 6 * Math.sin(delta * .42) * envelope / Math.max(1, distance);
      const sx = Math.max(0, Math.min(width - 1, Math.round(x - dx * shift)));
      const sy = Math.max(0, Math.min(height - 1, Math.round(y - dy * shift)));
      const src = (sy * width + sx) * 4;
      const dst = (y * width + x) * 4;
      // A narrow luminous crest keeps the wave visible even in empty sky.
      const crest = envelope * (.24 + .62 * Math.max(0, 1 - Math.abs(delta) / 1.7));
      const alpha = data[src + 3]! / 255 * (1 - crest);
      const total = alpha + crest;
      for (let channel = 0; channel < 3; channel++) {
        const glow = palette[channel]! * .64 + (dark ? 90 : 0);
        output.data[dst + channel] = (data[src + channel]! * alpha + glow * crest) / total;
      }
      output.data[dst + 3] = total * 255;
    }
  }
}

export function OrbitSky() {
  const sky = useRef<HTMLCanvasElement>(null);
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  useEffect(() => {
    const canvas = sky.current;
    if (!canvas) return;
    let lastPalette = "";
    let wasStation = document.documentElement.dataset.skyBody === "station";
    let scene: Scene | undefined;
    let output: ImageData | undefined;
    let frame = 0;
    let waves: Wave[] = [];
    const animate = (now: number) => {
      frame = 0;
      if (!scene || !output) return;
      const { ctx, image } = scene;
      // Reset only the affected squares before drawing overlapping waves.
      for (const { x, y } of waves) {
        for (let row = Math.max(0, y - margin); row < Math.min(image.height, y + margin); row++) {
          const first = (row * image.width + Math.max(0, x - margin)) * 4;
          const end = (row * image.width + Math.min(image.width, x + margin)) * 4;
          output.data.set(image.data.subarray(first, end), first);
        }
      }
      for (const wave of waves) {
        const age = Math.max(0, now - wave.start) / duration;
        if (age < 1) ripple(scene, output, wave, age);
      }
      for (const { x, y } of waves) {
        ctx.putImageData(output, 0, 0, x - margin, y - margin, margin * 2, margin * 2);
      }
      waves = waves.filter(wave => now - wave.start < duration);
      if (waves.length) frame = requestAnimationFrame(animate);
      else output = undefined;
    };
    const click = (event: MouseEvent) => {
      if (!scene || event.button !== 0 || event.detail === 0 || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest(
        'a, button, input, textarea, select, label, summary, [contenteditable], [role="button"], [role="dialog"], [role="menu"], [data-slot="orbit-rail"]'
      )) return;
      if (window.getSelection()?.isCollapsed === false) return;
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      if (!output) output = new ImageData(scene.image.data.slice(), canvas.width, canvas.height);
      // Give a displaced wave one last frame to restore its pixels.
      if (waves.length >= 5) waves[waves.length - 5]!.start = -duration;
      waves.push({
        x: Math.round((event.clientX - rect.left) * canvas.width / rect.width),
        y: Math.round((event.clientY - rect.top) * canvas.height / rect.height),
        start: performance.now(),
      });
      if (!frame) frame = requestAnimationFrame(animate);
    };
    if (!reduced) window.addEventListener("click", click, { passive: true });
    const draw = () => {
      const style = getComputedStyle(canvas);
      const dark = document.documentElement.classList.contains("dark");
      const isStation = document.documentElement.dataset.skyBody === "station";
      const key = [canvas.clientWidth, canvas.clientHeight, dark, style.color, style.borderTopColor, isStation].join("/");
      if (key === lastPalette) return;
      // The planet and the station change places with a short fade.
      if (wasStation !== isStation && !reduced) canvas.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 420, easing: "ease-out" });
      wasStation = isStation;
      lastPalette = key;
      waves = [];
      output = undefined;
      scene = paint(canvas, dark, isStation);
    };
    const resize = new ResizeObserver(draw);
    resize.observe(canvas);
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme-id", "style", "data-sky-body"] });
    return () => {
      resize.disconnect();
      theme.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("click", click);
    };
  }, [reduced]);

  return (
    <div className="orbit-sky" aria-hidden="true">
      <div className="sky-stage">
        <canvas ref={sky} />
        <div className="moon-path"><span /></div>
      </div>
    </div>
  );
}
