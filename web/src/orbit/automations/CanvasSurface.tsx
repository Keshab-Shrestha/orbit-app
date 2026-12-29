import type { CSSProperties, ReactNode } from "react";

import { ZoomControls } from "./ZoomControls";
import type { Viewport } from "./useViewport";

const GRID = 24;

export interface CanvasSurfaceProps {
  readonly viewport: Viewport;
  readonly testId: string;
  readonly layerTestId: string;
  /** Floating bar at the top left. */
  readonly toolbar?: ReactNode;
  /** World-space content: it sits in the panned and zoomed layer. */
  readonly children: ReactNode;
}

/** The endless board shared by Automations and Org: dotted grid, pan, zoom, zoom bar. */
export function CanvasSurface({ viewport, testId, layerTestId, toolbar, children }: CanvasSurfaceProps) {
  const { ref, transform, background, zoomIn, zoomOut, fit, zoomReset } = viewport;
  const { x, y, k } = transform;
  const cell = GRID * k;
  return (
    <div className="relative h-full min-h-0 w-full overflow-hidden">
      <div
        ref={ref}
        data-testid={testId}
        data-transform={`${Math.round(x * 100) / 100},${Math.round(y * 100) / 100},${Math.round(k * 1000) / 1000}`}
        className="absolute inset-0 cursor-grab touch-none overflow-hidden active:cursor-grabbing"
        style={{
          backgroundImage:
            "radial-gradient(circle, color-mix(in srgb, var(--orbit-fg-3) 30%, transparent) 1px, transparent 1.2px)",
          backgroundSize: `${cell}px ${cell}px`,
          backgroundPosition: `${x}px ${y}px`,
        }}
        onPointerDown={background.onPointerDown}
        onPointerMove={background.onPointerMove}
        onPointerUp={background.onPointerUp}
        onPointerCancel={background.onPointerCancel}
      >
        <div
          data-testid={layerTestId}
          className="absolute left-0 top-0 origin-top-left"
          style={{ transform: `translate(${x}px, ${y}px) scale(${k})`, transformOrigin: "0 0", "--zoom": k } as CSSProperties}
        >
          {children}
        </div>
      </div>
      {toolbar ? (
        <div className="pointer-events-none absolute inset-x-3 top-3 flex">
          <div className="pointer-events-auto min-w-0 max-w-full">{toolbar}</div>
        </div>
      ) : null}
      <ZoomControls percent={Math.round(k * 100)} onIn={zoomIn} onOut={zoomOut} onFit={fit} onReset={zoomReset} />
    </div>
  );
}
