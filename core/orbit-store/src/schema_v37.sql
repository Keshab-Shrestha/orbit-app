CREATE TABLE skill_changes (
    id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL,
    source_name TEXT NOT NULL,
    target_id TEXT,
    target_name TEXT,
    reason TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('proposed', 'applied', 'rejected', 'restored')),
    source_body TEXT,
    created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX skill_changes_active ON skill_changes(source_id) WHERE state IN ('proposed', 'applied');
