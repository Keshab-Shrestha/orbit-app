import type { Task } from "../api";

export const RATING_NOTE_MAX = 500;
export const RATING_STATES: ReadonlyArray<Task["state"]> = ["done", "failed", "needs-you"];

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

/** The note as the server stores it: trimmed, empty -> null. Returns an error text when it is not valid. */
export function checkRatingNote(text: string): { ok: true; note: string | null } | { ok: false; error: string } {
  const note = text.trim();
  if (note.length > RATING_NOTE_MAX) return { ok: false, error: `The note can have at most ${RATING_NOTE_MAX} characters` };
  if (CONTROL.test(note)) return { ok: false, error: "The note has a control character" };
  return { ok: true, note: note === "" ? null : note };
}

export type RatingPatch = { readonly rating?: number | null; readonly ratingNote?: string | null };

/** The patch of the fields that changed, or an error, or null when nothing changed. */
export function buildRatingPatch(
  saved: { readonly rating: number | null; readonly ratingNote: string | null },
  next: { readonly rating: number | null; readonly note: string },
): { ok: true; patch: RatingPatch | null } | { ok: false; error: string } {
  const checked = checkRatingNote(next.note);
  if (!checked.ok) return checked;
  const patch: { rating?: number | null; ratingNote?: string | null } = {};
  if (next.rating !== saved.rating) patch.rating = next.rating;
  if (checked.note !== saved.ratingNote) patch.ratingNote = checked.note;
  return { ok: true, patch: Object.keys(patch).length === 0 ? null : patch };
}
