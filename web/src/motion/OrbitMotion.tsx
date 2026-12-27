import { useClientSettings } from "../hooks/useSettings";
import { RenderErrorBoundary } from "../components/RenderErrorBoundary";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { BorderBeam } from "border-beam";
import { ThinkingOrb } from "thinking-orbs";
import { VoiceRing } from "voice-ring";
import { VoiceBeam } from "voice-glow";
import { useMediaQuery } from "../hooks/useMediaQuery";
import "./motion.css";

const Metal = lazy(async () => ({ default: (await import("metal-fx")).MetalFx }));
// Avoid a full-screen shader on software renderers. Probe once, outside React render.
let accelerated: boolean | undefined;
function supportsMosaic() {
  if (accelerated !== undefined) return accelerated;
  const gl = document.createElement("canvas").getContext("webgl2", {
    failIfMajorPerformanceCaveat: true,
  });
  const info = gl?.getExtension("WEBGL_debug_renderer_info");
  const renderer = gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  accelerated = gl !== null && !/swiftshader|llvmpipe|softpipe|software rasterizer/i.test(renderer);
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return accelerated;
}

const Mosaic = lazy(async () => {
  if (!supportsMosaic()) return { default: () => <span className="orbit-mosaic-tiles" /> };
  const { ImageGeneration } = await import("img-fx");
  return {
    default: () => (
      <ImageGeneration preset="pixels-organic" borderRadius={0}>
        <div style={{ width: "100%", height: "100%" }} />
      </ImageGeneration>
    ),
  };
});
const reduced = "(prefers-reduced-motion: reduce)";

export function LiquidFrame() {
  const glass = useClientSettings((settings) => settings.glassSurfaces);
  const opaque = useMediaQuery("(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)");
  return glass && !opaque ? <SilverFrame /> : null;
}

function SilverFrame() {
  const still = useMediaQuery(reduced);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const sync = () => setHidden(document.hidden);
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);
  return (
    <div className="orbit-silver" aria-hidden>
      {!still && (
        <RenderErrorBoundary fallback={null}>
          <Suspense fallback={null}>
            <Metal
              preset="silver"
              borderRadius={9}
              paused={hidden}
              ringCssPx={1.5}
              strength={0.42}
              glowGain={0.25}
              style={{ width: "100%", height: "100%" }}
            >
              <div style={{ width: "100%", height: "100%", background: "transparent" }} />
            </Metal>
          </Suspense>
        </RenderErrorBoundary>
      )}
    </div>
  );
}

export function WorkBeam({ children }: { children: ReactNode }) {
  const still = useMediaQuery(reduced);
  return (
    <BorderBeam
      className="orbit-beam"
      colorVariant="ice"
      size="sm"
      borderRadius={10}
      active={!still}
    >
      <div className="orbit-beam-content">{children}</div>
    </BorderBeam>
  );
}

export function AgentOrb({ searching = false }: { searching?: boolean }) {
  const still = useMediaQuery(reduced);
  return (
    <span aria-hidden className="inline-flex shrink-0">
      <ThinkingOrb size={20} paused={still} state={searching ? "searching" : "solving"} />
    </span>
  );
}

export function SpeechRing({
  phase,
  level,
  size = 42,
}: {
  phase: string;
  level: number;
  size?: number;
}) {
  const still = useMediaQuery(reduced);
  const state =
    phase === "listening" || phase === "speaking"
      ? phase
      : phase === "idle" || phase === "error"
        ? "idle"
        : "processing";
  return (
    <span aria-hidden data-testid="voice-meter" className="inline-flex shrink-0">
      <VoiceRing size={size} state={state} level={level} paused={still} />
    </span>
  );
}

export function SpeechGlow({ level, children }: { level: number; children: ReactNode }) {
  const still = useMediaQuery(reduced);
  return (
    <VoiceBeam
      type="pill"
      colorVariant="ocean"
      borderRadius={22}
      paused={still}
      active
      level={level}
    >
      <span className="inline-flex min-h-11 items-center rounded-full px-3">{children}</span>
    </VoiceBeam>
  );
}

export function Wave() {
  return (
    <span className="orbit-wave" aria-hidden>
      {[0, 1, 2, 3, 4].map((i) => (
        <i key={i} style={{ animationDelay: i * 90 + "ms" }} />
      ))}
    </span>
  );
}
export function LoadingPage() {
  return (
    <div
      className="flex flex-1 items-center justify-center gap-3 text-sm text-muted-foreground"
      role="status"
    >
      <Wave />
      Loading…
    </div>
  );
}

// The existing viewer owns decoding, authorization and zoom. Never fetch the asset again.
export function ImageReveal() {
  const still = useMediaQuery(reduced);
  const [done, finish] = useState(false);
  if (still || done) return null;
  return (
    <span
      aria-hidden
      className="orbit-mosaic"
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget) finish(true);
      }}
    >
      <RenderErrorBoundary fallback={null}>
        <Suspense fallback={null}>
          <Mosaic />
        </Suspense>
      </RenderErrorBoundary>
    </span>
  );
}
