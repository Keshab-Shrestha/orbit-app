-- Orbit store, schema 6 (ADR-028): reply drafts and the dismissed Home notices.
-- A reply draft holds private text (a message excerpt and a draft). No log and no error repeats it.
-- A hard delete (`POST /replies/clear`) relies on `secure_delete` and on the checkpoint that `Store::scrub` runs.
-- Nothing in Orbit makes a draft yet: no message channel exists. The store crate has `create_reply_draft` for the
-- writer of a later milestone. No HTTP route makes a draft.
CREATE TABLE reply_drafts (
    id         TEXT PRIMARY KEY CHECK (length(id) = 36),
    channel    TEXT NOT NULL CHECK (length(channel) BETWEEN 1 AND 60),
    sender     TEXT CHECK (sender IS NULL OR length(sender) BETWEEN 1 AND 200),
    message    TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 4000),
    draft      TEXT NOT NULL CHECK (length(draft) BETWEEN 1 AND 20000),
    state      TEXT NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed', 'inserted', 'dismissed')),
    created_at INTEGER NOT NULL,
    decided_at INTEGER
) STRICT;
CREATE INDEX reply_drafts_by_state ON reply_drafts (state, created_at);

-- A Home notice is derived from the data every time it is read. The owner can dismiss one. This table keeps only the
-- stable key of a dismissed notice. A key holds a kind and a subject (a count or a folder id), never user text.
CREATE TABLE dashboard_dismissals (
    notice_id    TEXT PRIMARY KEY CHECK (length(notice_id) BETWEEN 1 AND 200),
    dismissed_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
