import { SETTINGS_CARD } from "../../synara/panelStyles";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { StatusDot, type OrbitStatusTone } from "./StatusDot";

export interface ProcessItem {
  id: string;
  name: string;
  detail: string;
  status: string;
  tone: OrbitStatusTone;
  open: () => void;
  progress?: { done: number; total: number };
}

/** A numbered visual list and its speech commands use the same mounted targets. */
export function ProcessList({ items, label }: { items: ProcessItem[]; label: string }) {
  useVoiceTarget(JSON.stringify([label, items.map((row) => row.id)]));
  const describe = (row: ProcessItem) =>
    [
      row.name,
      row.status,
      row.detail,
      row.progress && row.progress.total > 0
        ? row.progress.done + " of " + row.progress.total
        : null,
    ].filter(Boolean).join(". ");
  useVoiceActions([
    {
      phrases: ["read " + label],
      run: () => items.map((row, i) => i + 1 + ". " + describe(row)).join(". ") || "Nothing here.",
    },
    ...items.map((row, i) => ({
      phrases: ["read " + label + " " + (i + 1)],
      run: () => describe(row),
    })),
    ...items.map((row, i) => ({
      phrases: ["open " + label + " " + (i + 1)],
      run: () => {
        row.open();
        return describe(row);
      },
    })),
  ]);
  return (
    <ol data-slot="process-list" aria-label={label} className={`${SETTINGS_CARD} divide-y divide-border/50 overflow-hidden`}>
      {items.map((row, i) => (
        <li key={row.id}>
          <button
            className="flex w-full items-center gap-3 px-(--box-padding) py-2.5 text-left text-sm transition-colors hover:bg-accent/60 focus-visible:-outline-offset-2"
            data-speech-action="local"
            onClick={row.open}
          >
            <span className="text-xs text-muted-foreground">{i + 1}</span>
            <span className="min-w-0 flex-1">
              <strong className="block truncate font-medium">{row.name}</strong>
              <span className="block break-words text-xs text-muted-foreground">{row.detail}</span>
              {row.progress && row.progress.total > 0 && (
                <progress
                  className="mt-1 block h-1 w-full accent-primary"
                  aria-label={row.name}
                  max={row.progress.total}
                  value={row.progress.done}
                />
              )}
            </span>
            <StatusDot label={row.status} tone={row.tone} />
          </button>
        </li>
      ))}
    </ol>
  );
}
