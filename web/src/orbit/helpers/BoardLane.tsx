import { CircleAlert, CircleCheck, CircleDashed, CirclePause, CircleX, LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";

import type { TaskState } from "../api";
import { cn } from "../../lib/utils";
import { taskTone } from "./format";
import { LANE_HINT } from "./transitions";

const laneIcons = {
  "needs-you": CircleAlert,
  queued: CircleDashed,
  running: LoaderCircle,
  held: CirclePause,
  done: CircleCheck,
  failed: CircleX,
} as const;

export interface BoardLaneProps {
  readonly lane: TaskState;
  readonly count: number;
  /** While a card is dragged: can it drop here? Null when nothing is dragged. */
  readonly drop: "allowed" | "blocked" | null;
  /** The pointer is over this lane. */
  readonly over: boolean;
  readonly children: ReactNode;
}

/** One lane: a recessed well with a header, count pill, and cards. */
export function BoardLane({ lane, count, drop, over, children }: BoardLaneProps) {
  const tone = taskTone(lane);
  const Icon = laneIcons[lane];
  return (
    <section
      data-lane={lane}
      data-drop={drop ?? undefined}
      data-empty={count === 0 || undefined}
      aria-label={`${tone.label} lane`}
      className={cn(
        "flex min-w-0 flex-col gap-(--app-density-row-gap) rounded-[var(--orbit-radius-lg)] border bg-[var(--orbit-inset-bg)] p-2.5 transition-[background-color,border-color,box-shadow,opacity] duration-200 ease-[var(--orbit-ease-out)]",
        lane === "needs-you"
          ? "border-[color-mix(in_srgb,var(--orbit-warn)_42%,var(--orbit-border))] bg-[linear-gradient(180deg,var(--orbit-warn-soft),transparent_140px),var(--orbit-inset-bg)]"
          : "border-[var(--orbit-border-subtle)]",
        drop === "allowed" && "border-dashed border-[var(--orbit-border-hover)] bg-[var(--orbit-inset-bg-hover)]",
        drop === "allowed" && over && "border-[var(--orbit-accent)] bg-[var(--orbit-live-soft)] ring-2 ring-[color-mix(in_srgb,var(--orbit-accent)_22%,transparent)]",
        drop === "blocked" && "opacity-45",
      )}
    >
      <header className="flex flex-wrap items-center gap-2 px-1.5 pb-1">
        <h2 className="text-[length:var(--orbit-text-reading)] leading-snug font-semibold text-foreground">{tone.label}</h2>
        <span className="rounded-full bg-muted px-1.5 text-[length:var(--orbit-text-caption)] font-medium tabular-nums text-muted-foreground">{count}</span>
        <span className="ml-auto flex shrink-0"><Icon aria-hidden="true" size={15} className={cn(
              "shrink-0",
              lane === "needs-you" && "text-[var(--orbit-warn)]",
              lane === "done" && "text-[var(--orbit-success)]",
              lane === "failed" && "text-[var(--orbit-danger)]",
              lane === "running" && "text-[var(--orbit-live)]",
            )} /></span>
        <p className={drop === "blocked" ? "w-full text-[length:var(--orbit-text-caption)] text-muted-foreground" : "sr-only"}>
          {drop === "blocked" ? "Not allowed from here" : LANE_HINT[lane]}
        </p>
      </header>
      {count === 0 ? (
        <p className="flex min-h-9 items-center justify-center rounded-lg border border-dashed sm:min-h-16 border-[var(--orbit-border)] text-[length:var(--orbit-text-body)] text-muted-foreground">
          Nothing here.
        </p>
      ) : (
        <div className="flex flex-col gap-2.5">{children}</div>
      )}
    </section>
  );
}
