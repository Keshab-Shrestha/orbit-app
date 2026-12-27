import { useEffect, useRef } from "react";
import { useVoiceState } from "../orbit/voice/voiceRuntime";
import "./companion.css";

/** Decorative companion. A single gaze update per paint, no camera or input history. */
export function Companion({ size = 96 }: { size?: number }) {
  const voice = useVoiceState();
  const orb = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = orb.current;
    if (!el) return;
    const motion = matchMedia("(prefers-reduced-motion: no-preference)");
    let pending = 0;
    let x = 0,
      y = 0;
    function center() {
      cancelAnimationFrame(pending);
      pending = 0;
      el?.style.removeProperty("--look");
    }
    function follow(event: PointerEvent) {
      if (!motion.matches || event.pointerType === "touch") return;
      x = event.clientX;
      y = event.clientY;
      if (pending) return;
      pending = requestAnimationFrame(() => {
        pending = 0;
        const box = el!.getBoundingClientRect();
        const dx = x - box.left - box.width / 2;
        const dy = y - box.top - box.height / 2;
        const scale = 1 / Math.hypot(120, dx, dy);
        el!.style.setProperty(
          "--look",
          "translate(" + dx * scale * 28 + "%," + dy * scale * 35 + "%)",
        );
      });
    }
    window.addEventListener("pointermove", follow, { passive: true });
    document.documentElement.addEventListener("pointerleave", center);
    window.addEventListener("blur", center);
    motion.addEventListener("change", center);
    return () => {
      window.removeEventListener("pointermove", follow);
      document.documentElement.removeEventListener("pointerleave", center);
      window.removeEventListener("blur", center);
      motion.removeEventListener("change", center);
      center();
    };
  }, []);
  return (
    <span
      className="glass-orb"
      data-phase={voice.phase}
      style={{
        width: size,
        boxShadow:
          voice.phase === "listening"
            ? `0 0 ${18 + 30 * voice.level}px #65eddf90,0 0 0 2px #77efde`
            : undefined,
      }}
      ref={orb}
      aria-hidden="true"
    >
      <span className="glass-tide" />
      <svg viewBox="0 0 120 120" fill="none" stroke="currentColor">
        {Array.from({ length: 18 }, (_, i) => (
          <path
            key={i}
            opacity={0.18 + i * 0.017}
            strokeWidth=".5"
            d={`M-5 ${58 - i * 1.4} C27 ${112 - i * 1.8} 58 ${46 + i * 4} 125 ${74 - i * 2.2}`}
          />
        ))}
      </svg>
      <span className="glass-face">
        <i />
        <i />
      </span>
    </span>
  );
}
