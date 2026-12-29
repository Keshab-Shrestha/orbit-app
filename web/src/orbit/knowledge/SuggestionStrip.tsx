import { macDesktop } from "../../lib/macDefaults";
import { useVoiceActions } from "../voice/voiceActions";
import { compareFacts } from "./memoryModel";
import type { MemoryFact } from "../api";
import { useEffect, useMemo, useState } from "react";
import { Sparkles } from "lucide-react";

import { Modal } from "../helpers/Modal";
import { SuggestionOrigin } from "./SuggestionOrigin";
import type { MemorySuggestion } from "../api";
import { Button } from "../../components/ui/button";

/** A long queue must not push the saved facts out of sight. */
const SHORT_QUEUE = 3;

/** Facts Orbit would like to keep. Accept or deny. Each answer can be undone from the toast. */
export function SuggestionStrip({
  suggestions,
  saved,
  busy,
  onAccept,
  onDeny,
}: {
  readonly saved?: readonly MemoryFact[];
  readonly suggestions: ReadonlyArray<MemorySuggestion>;
  readonly busy: boolean;
  readonly onAccept: (suggestion: MemorySuggestion) => Promise<boolean | undefined>;
  readonly onDeny: (suggestion: MemorySuggestion) => Promise<boolean | undefined>;
}) {
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? suggestions : suggestions.slice(0, SHORT_QUEUE);
  const review = suggestions.find((suggestion) => suggestion.id === reviewId);
  useVoiceActions(
    !macDesktop || review
      ? []
      : suggestions.map((suggestion, index) => ({
          phrases: ["review memory suggestion " + (index + 1)],
          run: () => {
            setReviewId(suggestion.id);
            return "Review memory suggestion " + (index + 1) + ". Say compare saved facts.";
          },
        })),
  );
  const decide = async (suggestion: MemorySuggestion, action: typeof onAccept) => {
    if (await action(suggestion)) setReviewId(null);
  };
  if (suggestions.length === 0) return null;
  return (
    <section
      aria-label="Suggestions"
      className="overflow-hidden rounded-[var(--orbit-radius-md)] border border-[color-mix(in_srgb,var(--orbit-live)_36%,var(--orbit-border))] bg-[var(--orbit-card-bg)] shadow-[var(--orbit-shadow-card)]"
    >
      <p className="flex items-center gap-2 border-b border-[var(--orbit-border-subtle)] bg-[var(--orbit-live-soft)] px-4 py-2.5 text-[length:var(--orbit-text-caption)] font-medium text-[var(--orbit-fg)]">
        <Sparkles aria-hidden="true" className="size-3.5 text-[var(--orbit-live)]" />
        Orbit suggests keeping{" "}
        {suggestions.length === 1 ? "this fact" : `these ${suggestions.length} facts`}
      </p>
      <ul className="divide-y divide-[var(--orbit-border-subtle)]">
        {shown.map((suggestion) => (
          <li
            key={suggestion.id}
            className="flex flex-wrap items-center gap-x-4 gap-y-2.5 px-4 py-3.5"
          >
            <div className="min-w-0 flex-1 basis-56">
              <p className="break-words text-[length:var(--orbit-text-body)] leading-relaxed text-[var(--orbit-fg)]">
                {suggestion.text}
              </p>
              <SuggestionOrigin
                source={suggestion.sourceRef}
                fallback={suggestion.source || undefined}
              />
            </div>
            <Button
              size="orbit"
              variant="outline"
              disabled={busy}
              onClick={() => setReviewId(suggestion.id)}
            >
              Review
            </Button>
          </li>
        ))}
      </ul>
      {suggestions.length > SHORT_QUEUE && (
        <button
          type="button"
          aria-expanded={showAll}
          className="w-full cursor-pointer border-t border-[var(--orbit-border-subtle)] px-4 py-2 text-left text-xs text-muted-foreground hover:text-foreground"
          onClick={() => setShowAll(!showAll)}
        >
          {showAll ? "Show fewer" : `Show ${suggestions.length - SHORT_QUEUE} more`}
        </button>
      )}
      {review && (
        <Modal title="Review memory suggestion" variant="drawer" onClose={() => setReviewId(null)}>
          <div className="space-y-4">
            <SuggestionOrigin source={review.sourceRef} fallback={review.source || undefined} />
            <p className="whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/40 p-3 text-sm">
              {review.text}
            </p>
            {macDesktop && saved && <FactComparison text={review.text} saved={saved} />}
            <p className="text-xs text-muted-foreground">
              Keeping this fact makes it available to Orbit Memory recall.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="orbit" disabled={busy} onClick={() => void decide(review, onAccept)}>
                Keep fact
              </Button>
              <Button
                size="orbit"
                variant="outline"
                disabled={busy}
                onClick={() => void decide(review, onDeny)}
              >
                Decline
              </Button>
              <Button size="orbit" variant="ghost" onClick={() => setReviewId(null)}>
                Close
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}

export function FactComparison({ text, saved }: { text: string; saved: readonly MemoryFact[] }) {
  // Delay comparisons during typing. Never show matches for an older draft.
  const [query, setQuery] = useState(text);
  useEffect(() => {
    if (query === text) return;
    const timer = setTimeout(() => setQuery(text), 300);
    return () => clearTimeout(timer);
  }, [text, query]);
  const matches = useMemo(() => (query.trim() ? compareFacts(query, saved) : []), [query, saved]);
  const ready = query === text;
  useVoiceActions([
    {
      phrases: ["compare saved facts", "read related memories"],
      run: () =>
        !ready
          ? "Comparing saved facts."
          : matches
              .map((m) => (m.exact ? "Same text. " : "Related. ") + m.row.text.slice(0, 240))
              .join(". ") || "No close text matches in saved facts or notes.",
    },
  ]);
  if (!ready || !text.trim()) return null;
  return (
    <section data-review-commands="memory" className="space-y-2 rounded-(--surface-radius) border bg-card border-(--surface-border) p-3 text-xs">
      <h3 className="font-medium">
        {matches[0]?.exact ? "Same text already saved" : "Related facts and notes"}
      </h3>
      {!matches.length && <p className="text-muted-foreground">No close text matches.</p>}
      {matches.map(({ row, exact }) => (
        <div key={row.id} className="space-y-1 border-t pt-2">
          <p className="text-muted-foreground">
            {exact ? "Same text" : "Similar wording"} · {row.kind} ·{" "}
            {new Date(row.createdAt).toLocaleDateString()}
          </p>
          <p className="whitespace-pre-wrap break-words">{row.text}</p>
          <SuggestionOrigin source={row.sourceRef} fallback={row.source || undefined} />
        </div>
      ))}
    </section>
  );
}
