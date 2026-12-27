import { cn } from "../../lib/utils";
import type { ThemeCardPreviewColors } from "./ThemePreviewCircles";

type Pane = { colors: ThemeCardPreviewColors; clip?: "left" | "right" };

// Draw each half in its own viewport so System shows both palettes without
// inheriting the surrounding settings button's background or selected styles.
function ThemeWireframePane({ colors, clip }: Pane) {
  const line = "rgb(127 127 127 / 0.28)";
  return (
    <svg
      className={cn(
        "absolute inset-y-0 h-full",
        clip ? "w-1/2" : "inset-x-0 w-full",
        clip === "right" ? "right-0" : "left-0",
      )}
      viewBox={clip ? (clip === "right" ? "100 0 100 128" : "0 0 100 128") : "0 0 200 128"}
      preserveAspectRatio="none"
      overflow="hidden"
      focusable="false"
    >
      <rect width="200" height="128" fill={colors.canvas} />
      <rect width="44" height="128" fill={colors.sidebar} />
      <path d="M44 0V128" stroke={line} />
      <rect x="6" y="10" width="32" height="10" rx="5" stroke={line} fill={colors.surface} />
      <rect x="6" y="28" width="32" height="9" rx="4" fill={colors.accentSurface} />
      <rect x="6" y="41" width="32" height="9" rx="4" fill={colors.messageSurface} />
      <rect x="6" y="54" width="26" height="9" rx="4" fill={colors.messageSurface} />
      <rect x="96" y="14" width="90" height="16" rx="8" fill={colors.messageSurface} />
      <path d="M57 45H154 M57 57H126" stroke={line} strokeWidth="6" strokeLinecap="round" />
      <rect x="52" y="96" width="136" height="22" rx="8" fill={colors.surface} stroke={line} />
      <rect x="59" y="105" width="48" height="4" rx="2" fill={line} />
      <circle cx="177" cy="107" r="6" fill={colors.messageAction} />
    </svg>
  );
}

export function ThemeWireframe({
  className,
  panes,
}: {
  className?: string;
  panes: ReadonlyArray<Pane>;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative block w-full overflow-hidden rounded-lg border border-border/60",
        className,
      )}
    >
      {panes.map((pane) => (
        <ThemeWireframePane {...pane} key={pane.clip ?? "pane"} />
      ))}
      {panes.length > 1 && <span className="absolute inset-y-0 left-1/2 border-l border-border" />}
    </span>
  );
}
