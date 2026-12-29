// The buttons and the options of the flat memory maps, and their voice commands.
import { Maximize, Minus, Plus, SlidersHorizontal } from "lucide-react";
import { useState } from "react";

import { macDesktop } from "../../lib/macDefaults";
import { IconButton } from "../ui";
import { useVoiceActions } from "../voice/voiceActions";
import type { Spacing } from "./mapForces";

const PANEL =
  "absolute right-3 bottom-16 z-20 flex w-64 flex-col gap-3 rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] bg-[var(--orbit-float-bg)] p-3.5 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)] shadow-[var(--orbit-shadow-float)]";
const SLIDERS = [
  ["Space between notes", "repel", 400, 3200, 50],
  ["Link length", "distance", 55, 220, 5],
  ["Pull to center", "pull", 0.004, 0.06, 0.002],
] as const;

export type NameMode = "auto" | "always" | "focus";

interface MapControlsProps {
  readonly zoom: (factor: number) => void;
  readonly fit: () => void;
  readonly spacing: Spacing;
  readonly onSpacing: (spacing: Spacing) => void;
  readonly grouped: boolean;
  /** Without this, the options have no switch for folders. */
  readonly onGrouped: ((grouped: boolean) => void) | undefined;
  readonly hasTopics: boolean;
  readonly showTopics: boolean;
  readonly onShowTopics: (shown: boolean) => void;
  readonly names: NameMode;
  readonly onNames: (names: NameMode) => void;
}

function Switch({ label, checked, onChange }: { readonly label: string; readonly checked: boolean; readonly onChange: (checked: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center justify-between">
      {label}
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}

export function MapControls(props: MapControlsProps) {
  const { zoom, fit, spacing, onSpacing, onGrouped } = props;
  const [isOpen, setOpen] = useState(false);
  useVoiceActions(
    macDesktop
      ? [
          {
            phrases: ["fit memory map", "show whole map", "fit memory orb", "show whole orb", "expand memory orb"],
            run: () => {
              fit();
              return "Showing the whole memory map.";
            },
          },
          {
            phrases: ["zoom memory in"],
            run: () => {
              zoom(1.25);
              return "Zoomed in.";
            },
          },
          {
            phrases: ["zoom memory out"],
            run: () => {
              zoom(0.8);
              return "Zoomed out.";
            },
          },
        ]
      : [],
  );
  return (
    <>
      {isOpen && (
        <div role="group" aria-label="Map spacing" className={PANEL}>
          {SLIDERS.map(([label, key, min, max, step]) => (
            <label key={key} className="flex flex-col gap-1">
              {label}
              <input
                type="range"
                min={min}
                max={max}
                step={step}
                value={spacing[key]}
                className="accent-[var(--orbit-accent)]"
                onChange={(event) => onSpacing({ ...spacing, [key]: Number(event.target.value) })}
              />
            </label>
          ))}
          {onGrouped && <Switch label="Group by folder" checked={props.grouped} onChange={onGrouped} />}
          {props.hasTopics && <Switch label="Shared topics" checked={props.showTopics} onChange={props.onShowTopics} />}
          <label className="flex cursor-pointer items-center justify-between">
            Names
            <select
              className="rounded-md border bg-background px-2 py-1"
              value={props.names}
              onChange={(event) => props.onNames(event.target.value as NameMode)}
            >
              <option value="auto">Automatic</option>
              <option value="always">Always</option>
              <option value="focus">On focus</option>
            </select>
          </label>
        </div>
      )}
      <div className="absolute right-3 bottom-3 flex items-center gap-0.5 rounded-full border border-[var(--orbit-border)] bg-[var(--orbit-float-bg)] p-1 shadow-[var(--orbit-shadow-sm)]">
        <IconButton label="Map spacing" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          <SlidersHorizontal aria-hidden="true" />
        </IconButton>
        <IconButton label="Zoom out" onClick={() => zoom(0.8)}>
          <Minus aria-hidden="true" />
        </IconButton>
        <IconButton label="Zoom in" onClick={() => zoom(1.25)}>
          <Plus aria-hidden="true" />
        </IconButton>
        <IconButton label="Show the whole map" onClick={fit}>
          <Maximize aria-hidden="true" />
        </IconButton>
      </div>
    </>
  );
}
