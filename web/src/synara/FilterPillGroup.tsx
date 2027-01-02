import { useLayoutEffect, useRef } from "react";
import { useVoiceActions } from "../orbit/voice/voiceActions";
// FILE: FilterPillGroup.tsx
// Purpose: Plain text pill group for list scope filters (chip background on the active
//          option only) — the pull requests involvement/state tabs and the Tasks filters.
// Layer: Shared list presentation
// Exports: FilterPillGroup

import { cn } from "~/lib/utils";
import { COARSE_HIT_AREA_CLASS_NAME, FOCUS_RING_CLASS_NAME } from "./touchTargetStyles";
const CHAT_SURFACE_CONTROL_ACTIVE_CLASS_NAME = "text-foreground";

export function FilterPillGroup<T extends string>({
  value,
  options,
  onChange,
  stacked = false,
  onIntent,
  ariaLabel,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
  stacked?: boolean;
  onIntent?: (value: T) => void;
  ariaLabel?: string;
}) {
  const group = useRef<HTMLDivElement>(null);
  const marker = useRef<HTMLSpanElement>(null);
  const last = useRef<T | null>(null);
  useLayoutEffect(() => {
    const root = group.current;
    const bar = marker.current;
    const selected = root?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    if (!root || !bar) return;
    bar.hidden = !selected;
    if (!selected) return;
    // Only a new choice slides. A page that opens, or text that changes its size, puts the mark in place at once.
    const place = (slides: boolean) => {
      if (!slides) bar.style.transition = "none";
      bar.style.width = selected.offsetWidth + "px";
      bar.style.height = selected.offsetHeight + "px";
      bar.style.transform = `translate(${selected.offsetLeft}px,${selected.offsetTop}px)`;
      if (!slides) {
        void bar.offsetWidth;
        bar.style.transition = "";
      }
    };
    place(last.current !== null && last.current !== value);
    last.current = value;
    let first = true;
    const observer = new ResizeObserver(() => {
      // The observer calls once at the start. That call must not stop the slide.
      if (first) first = false;
      else place(false);
    });
    observer.observe(root);
    for (const button of root.querySelectorAll("button")) observer.observe(button);
    return () => observer.disconnect();
  }, [value, stacked, options.length]);
  useVoiceActions(options.map(option => ({
    phrases: [(ariaLabel ?? "filter") + " " + option.value, "filter by " + option.value,
      "choose " + option.label.replace(/\s+\d+$/, "")],
    run: () => { onChange(option.value); return option.label; },
  })));
  return (
    // Sized off the shared UI font var so the pills track the user's font-size setting like
    // every Button-based control.
    <div ref={group} role="group" aria-label={ariaLabel} className={cn(
      "relative isolate grid gap-0.5 bg-(--segment) p-[3px] text-(length:--text-ui)",
      stacked ? "rounded-[10px] grid-cols-1 @max-[42rem]/automation:grid-cols-2 [&>button]:text-left" : "inline-flex w-fit rounded-full [&>button]:rounded-full [&>.orbit-filter-selection]:rounded-full max-w-full items-center flex-wrap",
    )}>
      <span ref={marker} hidden aria-hidden className="orbit-filter-selection" />
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onFocus={() => onIntent?.(option.value)}
          onPointerEnter={() => onIntent?.(option.value)}
          onClick={() => onChange(option.value)}
          className={cn(
            "rounded-[7px] px-3 py-1 motion-safe:transition-[background-color,color,box-shadow] motion-safe:duration-150",
            FOCUS_RING_CLASS_NAME,
            COARSE_HIT_AREA_CLASS_NAME,
            option.value === value
              ? CHAT_SURFACE_CONTROL_ACTIVE_CLASS_NAME
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
