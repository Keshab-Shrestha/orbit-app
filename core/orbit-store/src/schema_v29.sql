-- Improvements (ADR-161): an edit of a soul or an own skill that the Improver agent makes. A small edit is applied at once; a bigger one waits for the owner. old_text and new_text let the owner revert.
CREATE TABLE improvements (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('soul', 'skill')),
    target TEXT NOT NULL,
    target_name TEXT NULL,
    old_text TEXT NOT NULL,
    new_text TEXT NOT NULL,
    why TEXT NOT NULL CHECK (length(why) BETWEEN 1 AND 1000),
    evidence TEXT NOT NULL DEFAULT '[]',
    state TEXT NOT NULL CHECK (state IN ('applied', 'proposed', 'rejected', 'reverted')),
    source_agent TEXT NULL,
    applied_version INTEGER NULL,
    created_at INTEGER NOT NULL,
    decided_at INTEGER NULL
) STRICT;
CREATE INDEX improvements_state ON improvements (state, created_at);
CREATE INDEX improvements_target ON improvements (target, created_at);
