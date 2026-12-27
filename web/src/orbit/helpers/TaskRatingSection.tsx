import { macDesktop } from "../../lib/macDefaults";
import { useVoiceActions } from "../voice/voiceActions";
import { useState } from "react";

import type { Task } from "../api";
import { Button } from "../../components/ui/button";
import { Section } from "../ui";
import { ErrorLine, TextArea } from "./controls";
import { buildRatingPatch, RATING_NOTE_MAX, RATING_STATES, type RatingPatch } from "./taskRating";

const STARS = [1, 2, 3, 4, 5] as const;

/** "Rate this result": five stars, an optional note, and Save. The Improver reads both. */
export function TaskRatingSection({
  task,
  onRate,
}: {
  readonly task: Task;
  readonly onRate: (patch: RatingPatch) => Promise<void>;
}) {
  const [rating, setRating] = useState<number | null>(task.rating);
  const [note, setNote] = useState(task.ratingNote ?? "");
  const [noteOpen, setNoteOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useVoiceActions(
    macDesktop && RATING_STATES.includes(task.state) && !saving
      ? STARS.map((star) => ({
          phrases: ["rate this result " + star, "rate this task " + star],
          run: () => {
            setRating(star);
            return star + " out of 5 selected. Review and save to share your feedback.";
          },
        }))
      : [],
  );
  if (!RATING_STATES.includes(task.state)) return null;

  const built = buildRatingPatch(task, { rating, note });
  const patch = built.ok ? built.patch : null;
  const showNote = noteOpen || note !== "" || (rating !== null && rating <= 3);

  const save = () => {
    if (!built.ok) return setProblem(built.error);
    if (built.patch === null) return;
    setProblem(null);
    setSaving(true);
    onRate(built.patch).then(
      () => setSaving(false),
      () => {
        setSaving(false);
        setProblem("Feedback could not be saved. Your draft is still here.");
      },
    );
  };

  return (
    <Section title="Rate this result">
      <div className="flex flex-col gap-2">
        {macDesktop && (
          <p className="text-xs text-muted-foreground">
            Orbit uses saved feedback to suggest changes to agents and skills.
          </p>
        )}
        <div role="group" data-review-commands="rating" aria-label="Rating" className="flex gap-1">
          {STARS.map((star) => (
            <Button
              key={star}
              size="orbit"
              variant="ghost"
              type="button"
              aria-label={star === 1 ? "1 star" : `${star} stars`}
              aria-pressed={rating === star}
              className="h-7 px-1.5 text-[length:var(--orbit-text-reading)]"
              onClick={() => setRating(rating === star ? null : star)}
            >
              {rating !== null && star <= rating ? "★" : "☆"}
            </Button>
          ))}
        </div>
        {showNote ? (
          <>
            <TextArea
              aria-label="What should Orbit repeat or change? (optional)"
              placeholder="What should Orbit repeat or change? (optional)"
              maxLength={RATING_NOTE_MAX}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
            <span className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
              {note.length}/{RATING_NOTE_MAX}
            </span>
          </>
        ) : (
          <div>
            <Button size="orbit" variant="outline" type="button" onClick={() => setNoteOpen(true)}>
              Add a note
            </Button>
          </div>
        )}
        {problem ? <ErrorLine>{problem}</ErrorLine> : null}
        <div className="flex justify-end">
          <Button
            size="orbit"
            variant="outline"
            type="button"
            disabled={patch === null || saving}
            onClick={save}
          >
            Save
          </Button>
        </div>
      </div>
    </Section>
  );
}
