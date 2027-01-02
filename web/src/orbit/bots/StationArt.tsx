import "./stationArt.css";
import { useEffect, useRef } from "react";

import { stationLight } from "../../background/station";

/** The station of a bot on a card, drawn in dots. */
export function StationArt({ size }: { readonly size: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    const draw = () => {
      const style = getComputedStyle(element);
      const shine = document.documentElement.classList.contains("dark") ? 0.65 : 0.25;
      context.clearRect(0, 0, size, size);
      const half = size / 2;
      for (let row = 0; row < size; row++) {
        for (let column = 0; column < size; column++) {
          const hit = stationLight(((column - half) / half) * 1.12, ((row - half) / half) * 1.12);
          if (!hit) continue;
          const light = Math.min(1, Math.max(0, hit.light));
          context.globalAlpha = Math.min(1, 0.3 + 0.75 * light);
          context.fillStyle = hit.isWarm ? style.borderTopColor : style.color;
          context.fillRect(column, row, 1, 1);
          context.globalAlpha = light * shine;
          context.fillStyle = "#fff";
          context.fillRect(column, row, 1, 1);
        }
      }
    };
    draw();
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme-id"] });
    return () => theme.disconnect();
  }, [size]);
  return <canvas ref={canvas} className="station-art" width={size} height={size} style={{ width: size, height: size }} aria-hidden />;
}

/** The small icon of a bot in a list. */
export const StationIcon = () => (
  <svg className="station-icon" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden>
    <rect x="6.1" y="4.6" width="3.8" height="6.8" rx="1.5" transform="rotate(-18 8 8)" fill="currentColor" stroke="none" />
    <ellipse cx="8" cy="8" rx="7" ry="2.5" transform="rotate(-18 8 8)" />
    <path d="M4.4 1.9l4-1.3M7.6 15.4l4-1.3" />
  </svg>
);
