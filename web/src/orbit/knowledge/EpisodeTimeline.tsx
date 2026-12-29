import { Inspect } from "../ui/ReviewPanel";
import { ChevronRight } from "lucide-react";
import { useState } from "react";

import type { MemoryFact } from "../api";
import { Mono } from "../ui";
import { ConfirmButton } from "./controls";
import { LONG_TEXT } from "./memoryModel";
import { dayLabel, formatTime, groupByDay } from "./time";

function Episode({
  episode,
  tools,
  busy,
  onForget,
}: {
  readonly episode: MemoryFact;
  readonly tools?: React.ReactNode;
  readonly busy: boolean;
  readonly onForget: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const long = episode.text.length > LONG_TEXT;
  return (
    <li className="orbit-memory-record flex gap-3 py-2.5">
      <Mono className="w-11 shrink-0 pt-0.5">{formatTime(episode.createdAt)}</Mono>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {long ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="flex cursor-pointer items-start gap-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)]"
          >
            <ChevronRight
              aria-hidden="true"
              className={`mt-0.5 size-3.5 shrink-0 text-[var(--orbit-fg-3)] transition-transform ${open ? "rotate-90" : ""}`}
            />
            <span
              className={`break-words text-[length:var(--orbit-text-body)] leading-5 ${open ? "" : "line-clamp-2"}`}
            >
              {episode.text}
            </span>
          </button>
        ) : (
          <p className="break-words text-[length:var(--orbit-text-body)] leading-5">
            {episode.text}
          </p>
        )}
        <div className="flex min-w-0 items-center gap-2">
          <span title={episode.source} className="min-w-0 truncate text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
            {episode.source}
          </span>
          <span className="orbit-memory-actions">
            {tools}
            <Inspect area="memory" id={episode.id} compact />
            <ConfirmButton
              label="Forget"
              confirmLabel="Forget it"
              variant="ghost"
              disabled={busy}
              onConfirm={() => onForget(episode.id)}
            />
          </span>
        </div>
      </div>
    </li>
  );
}

/** Episodes in a timeline, one group per day, newest first. */
export function EpisodeTimeline({
  episodes,
  oldest,
  actions,
  now,
  busy,
  onForget,
}: {
  readonly episodes: ReadonlyArray<MemoryFact>;
  readonly oldest?: boolean;
  readonly actions?: (row: MemoryFact) => React.ReactNode;
  readonly now: Date;
  readonly busy: boolean;
  readonly onForget: (id: string) => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      {groupByDay(episodes, oldest).map((group) => (
        <section key={group.key} aria-label={dayLabel(group.key, now)}>
          <h3 className="mb-2 text-[length:var(--orbit-text-caption)] font-medium text-[var(--orbit-fg-2)]">
            {dayLabel(group.key, now)}
            <span className="ml-2 font-normal text-[var(--orbit-fg-2)] tabular-nums">
              {group.items.length}
            </span>
          </h3>
          <ul className="divide-y divide-[var(--orbit-border)] border-l border-[var(--orbit-border)] pl-3">
            {group.items.map((episode) => (
              <Episode
                key={episode.id}
                episode={episode}
                tools={actions?.(episode)}
                busy={busy}
                onForget={onForget}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
