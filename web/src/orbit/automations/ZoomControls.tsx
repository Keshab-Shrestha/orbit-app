import { Minus, Plus } from "lucide-react";

import { Button } from "../../components/ui/button";
import { IconButton } from "../ui";

export interface ZoomControlsProps {
  readonly percent: number;
  readonly onIn: () => void;
  readonly onOut: () => void;
  readonly onFit: () => void;
  readonly onReset: () => void;
}

/** Floating zoom bar at the bottom right of the canvas. */
export function ZoomControls({ percent, onIn, onOut, onFit, onReset }: ZoomControlsProps) {
  return (
    <div
      role="group"
      aria-label="Zoom"
      className="orbit-glass-bar absolute bottom-3.5 right-3.5 flex items-center gap-0.5 rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] p-1"
    >
      <IconButton label="Zoom out" onClick={onOut}>
        <Minus aria-hidden="true" />
      </IconButton>
      <span
        aria-live="off"
        data-testid="zoom-percent"
        className="w-11 text-center font-[family-name:var(--orbit-font-mono)] text-[length:var(--orbit-text-caption)] tabular-nums text-[var(--orbit-fg-2)]"
      >
        {percent}%
      </span>
      <IconButton label="Zoom in" onClick={onIn}>
        <Plus aria-hidden="true" />
      </IconButton>
      <Button size="orbit" variant="ghost" onClick={onFit} title="Fit to content">
        Fit
      </Button>
      <Button size="orbit" variant="ghost" onClick={onReset} title="Zoom to 100%">
        100%
      </Button>
    </div>
  );
}
