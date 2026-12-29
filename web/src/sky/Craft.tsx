import type { CSSProperties, ReactNode } from "react";
import type { CraftShape } from "./craftKind";
import type { SkyState } from "./skyLayout";

/** Colors come from `--hue` (see `.craft` in sky.css). `--c-w` is the light of the windows while the craft has a state. */
const ART: Readonly<Record<Exclude<CraftShape, "base">, ReactNode>> = {
  sat: (
    <>
      <path d="M20 32H8M44 32h12" stroke="var(--c-s)" strokeWidth="2"/>
      <rect x="1" y="22" width="18" height="20" rx="1.5" fill="var(--c-q)"/>
      <path d="M1 32h18M7 22v20M13 22v20" stroke="var(--c-l)" strokeWidth="0.9" opacity="0.75"/>
      <rect x="45" y="22" width="18" height="20" rx="1.5" fill="var(--c-p)"/>
      <path d="M45 32h18M51 22v20M57 22v20" stroke="var(--c-d)" strokeWidth="0.9" opacity="0.7"/>
      <rect x="22" y="19" width="20" height="26" rx="4" fill="var(--c-h)"/>
      <path d="M35 19h3a4 4 0 0 1 4 4v18a4 4 0 0 1-4 4h-3z" fill="var(--c-s)"/>
      <circle cx="30" cy="33" r="5" fill="var(--c-d)"/>
      <circle cx="30" cy="33" r="2.6" fill="var(--c-w,var(--c-p))"/>
      <path d="M32 19v-6" stroke="var(--c-s)" strokeWidth="2"/>
      <path d="M24 7q8 9 16 0z" fill="var(--c-h)"/>
      <circle cx="32" cy="5.5" r="1.8" fill="var(--c-w,var(--c-s))"/>
    </>
  ),
  scope: (
    <>
      <g transform="rotate(-34 32 32)">
        <rect x="25" y="3" width="14" height="14" rx="1.5" fill="var(--c-p)"/>
        <path d="M25 10h14M32 3v14" stroke="var(--c-d)" strokeWidth="0.9" opacity="0.7"/>
        <rect x="25" y="47" width="14" height="14" rx="1.5" fill="var(--c-q)"/>
        <path d="M25 54h14M32 47v14" stroke="var(--c-l)" strokeWidth="0.9" opacity="0.7"/>
        <path d="M32 16v32" stroke="var(--c-s)" strokeWidth="2.4"/>
        <rect x="10" y="22" width="16" height="20" rx="3" fill="var(--c-s)"/>
        <rect x="24" y="20" width="30" height="24" rx="3" fill="var(--c-h)"/>
        <path d="M24 36h30v5a3 3 0 0 1-3 3H27a3 3 0 0 1-3-3z" fill="var(--c-s)"/>
        <rect x="33" y="20" width="4" height="24" fill="var(--c-p)"/>
        <ellipse cx="54" cy="32" rx="4.5" ry="12" fill="var(--c-d)"/>
        <ellipse cx="54.5" cy="32" rx="2.6" ry="7.5" fill="var(--c-w,var(--c-q))"/>
        <path d="M54 20l8-7" stroke="var(--c-h)" strokeWidth="2.6" strokeLinecap="round"/>
      </g>
    </>
  ),
  pod: (
    <>
      <path d="M21 46h22l3 12H18z" fill="var(--c-q)"/>
      <path d="M27 46l-2 12M37 46l2 12" stroke="var(--c-l)" strokeWidth="0.9" opacity="0.7"/>
      <path d="M25 9h14l10 34q-17 7-34 0z" fill="var(--c-h)"/>
      <path d="M34 9h5l10 34q-6 2.4-12 3z" fill="var(--c-s)"/>
      <path d="M15 43q17 7 34 0l-1 4q-16 6-32 0z" fill="var(--c-d)"/>
      <path d="M26 5h12l1 4H25z" fill="var(--c-p)"/>
      <rect x="23" y="24" width="7" height="8" rx="2.4" fill="var(--c-w,var(--c-d))"/>
      <rect x="34" y="24" width="7" height="8" rx="2.4" fill="var(--c-w,var(--c-d))"/>
    </>
  ),
  dish: (
    <>
      <path d="M32 40L6 54M34 42l20 12" stroke="var(--c-s)" strokeWidth="2"/>
      <rect x="1" y="50" width="9" height="8" rx="1.5" fill="var(--c-p)"/>
      <circle cx="56" cy="55" r="3.2" fill="var(--c-q)"/>
      <path d="M22 34h20l4 7-4 8H22l-4-8z" fill="var(--c-s)"/>
      <path d="M22 34h14l3 7-3 8H22l-4-8z" fill="var(--c-h)"/>
      <rect x="25" y="38" width="7" height="6" rx="1.4" fill="var(--c-w,var(--c-d))"/>
      <path d="M5 14q27 34 54 0z" fill="var(--c-h)"/>
      <path d="M34 14h25Q48 28 34 31z" fill="var(--c-s)"/>
      <ellipse cx="32" cy="14" rx="27" ry="6" fill="var(--c-d)"/>
      <ellipse cx="32" cy="14.5" rx="21" ry="4" fill="var(--c-q)"/>
      <path d="M22 15L32 3l10 12" fill="none" stroke="var(--c-h)" strokeWidth="1.6"/>
      <circle cx="32" cy="3.5" r="2.6" fill="var(--c-w,var(--c-p))"/>
    </>
  ),
  lander: (
    <>
      <path d="M18 40L7 56M46 40l11 16M26 44l-4 12M38 44l4 12" stroke="var(--c-s)" strokeWidth="2.4" strokeLinecap="round"/>
      <path d="M2 57h10M52 57h10M18 57h8M38 57h8" stroke="var(--c-h)" strokeWidth="2.6" strokeLinecap="round"/>
      <path d="M14 32h36l3 7-3 7H14l-3-7z" fill="var(--c-p)"/>
      <path d="M38 32h12l3 7-3 7H38z" fill="var(--c-q)"/>
      <path d="M28 46h8l3 7H25z" fill="var(--c-d)"/>
      <path d="M20 12h24l6 9-6 11H20l-6-11z" fill="var(--c-h)"/>
      <path d="M36 12h8l6 9-6 11h-8z" fill="var(--c-s)"/>
      <path d="M22 18l7 2-3 7z" fill="var(--c-w,var(--c-d))"/>
      <path d="M39 18l-7 2 3 7z" fill="var(--c-w,var(--c-d))"/>
      <path d="M40 12V5" stroke="var(--c-s)" strokeWidth="1.8"/>
      <circle cx="40" cy="4" r="2" fill="var(--c-w,var(--c-p))"/>
    </>
  ),
  rocket: (
    <>
      <g transform="rotate(38 32 32)">
        <g className="craft-flame">
          <path d="M26 52q6 16 12 0z" fill="#ffd27a"/>
          <path d="M29 52q3 9 6 0z" fill="#fff6d8"/>
        </g>
        <path d="M22 34L12 48v7l11-6zM42 34l10 14v7l-11-6z" fill="var(--c-p)"/>
        <path d="M32 2c9 9 11 19 11 28l-3 21H24l-3-21C21 21 23 11 32 2z" fill="var(--c-h)"/>
        <path d="M32 2c9 9 11 19 11 28l-3 21h-6c3-16 3-34-2-49z" fill="var(--c-s)"/>
        <path d="M32 2c3.6 3.6 6 7.6 7.8 11.5H24.2C26 9.6 28.4 5.6 32 2z" fill="var(--c-p)"/>
        <circle cx="31" cy="25" r="5.4" fill="var(--c-d)"/>
        <circle cx="31" cy="25" r="3.2" fill="var(--c-w,var(--c-q))"/>
        <rect x="25" y="50" width="14" height="4" rx="1.5" fill="var(--c-d)"/>
      </g>
    </>
  ),
  station: (
    <>
      <g transform="rotate(-14 48 48)">
        <path d="M48 6v84" stroke="var(--c-s)" strokeWidth="3"/>
        <g fill="var(--c-q)">
          <rect x="30" y="4" width="15" height="17" rx="1.5"/>
          <rect x="30" y="75" width="15" height="17" rx="1.5"/>
        </g>
        <g fill="var(--c-p)">
          <rect x="51" y="4" width="15" height="17" rx="1.5"/>
          <rect x="51" y="75" width="15" height="17" rx="1.5"/>
        </g>
        <path d="M30 12.5h15M51 12.5h15M30 83.5h15M51 83.5h15M37.5 4v17M58.5 4v17M37.5 75v17M58.5 75v17" stroke="var(--c-d)" strokeWidth="1" opacity="0.75"/>
        <path d="M10 48a38 15 0 0 1 76 0" fill="none" stroke="var(--c-s)" strokeWidth="6"/>
        <rect x="37" y="26" width="22" height="44" rx="8" fill="var(--c-h)"/>
        <path d="M51 26a8 8 0 0 1 8 8v28a8 8 0 0 1-8 8z" fill="var(--c-s)"/>
        <rect x="37" y="36" width="22" height="3.5" fill="var(--c-p)"/>
        <path d="M10 48a38 15 0 0 0 76 0" fill="none" stroke="var(--c-d)" strokeWidth="9"/>
        <path d="M10 48a38 15 0 0 0 76 0" fill="none" stroke="var(--c-h)" strokeWidth="6.5"/>
        <g fill="var(--c-w,var(--c-q))">
          <circle cx="17" cy="54.8" r="1.9"/>
          <circle cx="27" cy="59.8" r="1.9"/>
          <circle cx="38" cy="62.3" r="1.9"/>
          <circle cx="48" cy="63" r="1.9"/>
          <circle cx="58" cy="62.3" r="1.9"/>
          <circle cx="69" cy="59.8" r="1.9"/>
          <circle cx="79" cy="54.8" r="1.9"/>
        </g>
      </g>
    </>
  ),
};

const GROUND = 66;
const WINDOW = "var(--c-w,#ffe9b0)";

/** A number from 0 to 1 for each call. The same name gives the same numbers. */
function numbersOf(name: string): () => number {
  let seed = [...name].reduce((sum, letter) => Math.imul(sum ^ letter.charCodeAt(0), 16777619), 2166136261) + 11;
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mix = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mix = (mix + Math.imul(mix ^ (mix >>> 7), 61 | mix)) ^ mix;
    return ((mix ^ (mix >>> 14)) >>> 0) / 4294967296;
  };
}

/** The towers under the dome. Each name has its own skyline. */
function Towers({ name }: { readonly name: string }) {
  const next = numbersOf(name);
  const towers: ReactNode[] = [];
  for (let x = 20; x < 72; ) {
    const width = 7 + Math.floor(next() * 6);
    const middle = 1 - Math.abs((x + width / 2 - 48) / 30);
    const top = GROUND - 10 - middle * 30 * (0.55 + next() * 0.45);
    const isLight = next() < 0.5;
    const windows: ReactNode[] = [];
    for (let y = top + 5; y < 62; y += 6)
      if (next() < 0.62) windows.push(<rect key={y} x={x + 1.8} y={y} width={width * 0.36} height="2.4" fill={WINDOW} />);
    towers.push(
      <g key={x}>
        <rect x={x} y={top} width={width} height={GROUND - top} rx="1.5" fill={isLight ? "var(--c-h)" : "var(--c-p)"} />
        <rect x={x + width * 0.62} y={top} width={width * 0.38} height={GROUND - top} fill="var(--c-q)" opacity="0.55" />
        {windows}
        {next() < 0.35 && <path d={`M${x + width / 2} ${top}v-6`} stroke="var(--c-s)" strokeWidth="1.4" />}
      </g>,
    );
    x += width + 1.6;
  }
  return towers;
}

function Base({ name }: { readonly name: string }) {
  return (
    <>
      <path d="M22 74l-9 15M74 74l9 15M40 76l-3 13M56 76l3 13" stroke="var(--c-s)" strokeWidth="3" strokeLinecap="round" />
      <path d="M12 66a36 47 0 0 1 72 0z" fill="hsl(200 60% 70%)" opacity="0.12" />
      <Towers name={name} />
      <path d="M12 66a36 47 0 0 1 72 0" fill="none" stroke="var(--c-l)" strokeWidth="1.8" opacity="0.85" />
      <path d="M22 47a30 36 0 0 1 14-20" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" opacity="0.7" />
      <rect x="6" y="65" width="84" height="7" rx="3.5" fill="var(--c-h)" />
      <path d="M12 72h72l-9 6H21z" fill="var(--c-q)" />
      <path d="M18 68.5h.01M48 68.5h.01M78 68.5h.01" stroke="var(--c-w,var(--c-p))" strokeWidth="3" strokeLinecap="round" />
    </>
  );
}

/** The base for a menu: only the dome and two towers stay readable at this size. */
const SMALL_BASE = (
  <>
    <path d="M2 11a6 7.5 0 0 1 12 0z" fill="var(--c-p)" />
    <path d="M5.5 11V7h2v4M9 11V5.5h2V11" fill="var(--c-h)" />
    <rect x="1" y="11" width="14" height="2.4" rx="1.2" fill="var(--c-h)" />
  </>
);
const SMALL = 24;

export interface CraftProps {
  readonly kind: CraftShape;
  readonly size: number;
  /** The skyline of a base comes from the name of the project. */
  readonly name?: string;
  /** Without a hue, the craft takes the color of its group. */
  readonly hue?: number;
  readonly state?: SkyState;
}

/** A picture for one agent, team or project. The text next to it carries the name. */
export function Craft({ kind, size, name = "", hue, state = "idle" }: CraftProps) {
  const isTiny = kind === "base" && size < SMALL;
  const isLarge = kind === "station" || kind === "base";
  return (
    <span className="craft" aria-hidden data-craft={kind} data-state={state}
      style={{ "--craft": size + "px", ...(hue === undefined ? {} : { "--hue": hue }) } as CSSProperties}>
      <svg viewBox={isTiny ? "0 0 16 16" : isLarge ? "0 0 96 96" : "0 0 64 64"}>
        {kind === "base" ? (isTiny ? SMALL_BASE : <Base name={name} />) : ART[kind]}
      </svg>
    </span>
  );
}
