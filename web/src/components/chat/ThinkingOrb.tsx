// EasyUI Thinking Orb (MIT), adapted for the small inline activity indicator.
// https://easyui.site/components/thinking-orb — see third-party-licenses/easyui/LICENSE.
import { observeVisibleAnimation } from "../../lib/visibleAnimation";

// Project EasyUI's golden spiral distribution onto a sphere once. At 18px a
// rotating SVG keeps the depth cue without a separate canvas loop per row.
const particles = Array.from({ length: 45 }, (_, index) => {
  const phi = Math.acos(1 - (2 * (index + 0.5)) / 45);
  const theta = Math.PI * (1 + Math.sqrt(5)) * index;
  const depth = Math.sin(phi) * Math.sin(theta);
  return (
    <circle key={index} cx={10 + 8 * Math.sin(phi) * Math.cos(theta)}
      cy={10 + 8 * Math.cos(phi)} r={0.67 + 0.28 * depth}
      opacity={0.64 + 0.34 * depth} />
  );
});

export function ThinkingOrb() {
  return (
    <svg aria-hidden="true" ref={observeVisibleAnimation} viewBox="0 0 20 20"
      className="size-[18px] shrink-0 fill-current text-foreground/80 motion-safe:animate-[spin_12s_linear_infinite]"
      style={{ animationPlayState: "var(--visible-animation-state, paused)" }}>
      {particles}
    </svg>
  );
}
