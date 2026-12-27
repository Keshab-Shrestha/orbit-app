-- The owner may add a short note to the rating of a task ("What went wrong?"). The Improver reads it.
ALTER TABLE tasks ADD COLUMN rating_note TEXT CHECK (rating_note IS NULL OR length(rating_note) BETWEEN 1 AND 500);
