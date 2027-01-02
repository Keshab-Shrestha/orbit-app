import type { CSSProperties } from "react";
import type { CraftShape } from "./craftKind";

export type SkyState = "working" | "waiting" | "failed" | "idle";

const TURN: Readonly<Record<CraftShape, number>> = {
  base: 0, sat: 40, scope: 90, pod: 140, dish: 190, lander: 240, rocket: 300,
};

export interface CraftProps {
  readonly kind: CraftShape;
  readonly size: number;
  readonly name?: string;
  readonly hue?: number;
  readonly state?: SkyState;
}

/** Abstract loop mark for an agent, team or project. Not a spacecraft. */
export function Craft({ kind, size, hue, state = "idle" }: CraftProps) {
  return (
    <span className="craft" aria-hidden data-craft={kind} data-state={state}
      style={{ "--craft": size + "px", ...(hue === undefined ? {} : { "--hue": hue }) } as CSSProperties}>
      <svg viewBox="0 0 64 64">
        <rect x="4" y="4" width="56" height="56" rx="15" fill="var(--c-q)" opacity="0.16" />
        <g transform={`rotate(${TURN[kind]} 32 32)`}>
          <path d="M45 20a15 15 0 1 0 2 10" fill="none" stroke="var(--c-p)" strokeWidth="6.5" strokeLinecap="round" />
          <circle cx="48" cy="32" r="4.2" fill="var(--c-w,var(--c-p))" />
        </g>
      </svg>
    </span>
  );
}
