-- Orbit store, schema 2: memory (kept items, suggestions) and brain (notes, source folders).
-- Ids are UUID text. Times are epoch milliseconds. The connection runs with secure_delete on,
-- so a delete overwrites the old bytes in the file.

-- Facts, episodes and notes that Orbit keeps. A forget is a real DELETE of the row.
CREATE TABLE memory_items (
    id         TEXT PRIMARY KEY CHECK (length(id) = 36),
    kind       TEXT NOT NULL CHECK (kind IN ('fact', 'episode', 'note')),
    text       TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 8000),
    source     TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX memory_items_by_kind ON memory_items (kind, created_at);

-- A fact Orbit would like to keep. Only a later memory writer adds rows (through the store crate).
-- A denied row stays, so that writer can skip the same text.
CREATE TABLE memory_suggestions (
    id         TEXT PRIMARY KEY CHECK (length(id) = 36),
    text       TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 8000),
    source     TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    state      TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'accepted', 'denied')),
    fact_id    TEXT REFERENCES memory_items (id) ON DELETE SET NULL,
    decided_at INTEGER
) STRICT;

-- Notes the person writes. `seq` is the stable key of the full-text index (VACUUM keeps it).
CREATE TABLE brain_notes (
    seq        INTEGER PRIMARY KEY AUTOINCREMENT,
    id         TEXT NOT NULL UNIQUE CHECK (length(id) = 36),
    title      TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 800),
    body       TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;

CREATE VIRTUAL TABLE brain_fts USING fts5 (
    title, body, content = 'brain_notes', content_rowid = 'seq', tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER brain_notes_ai AFTER INSERT ON brain_notes BEGIN
    INSERT INTO brain_fts (rowid, title, body) VALUES (new.seq, new.title, new.body);
END;
CREATE TRIGGER brain_notes_ad AFTER DELETE ON brain_notes BEGIN
    INSERT INTO brain_fts (brain_fts, rowid, title, body) VALUES ('delete', old.seq, old.title, old.body);
END;
CREATE TRIGGER brain_notes_au AFTER UPDATE ON brain_notes BEGIN
    INSERT INTO brain_fts (brain_fts, rowid, title, body) VALUES ('delete', old.seq, old.title, old.body);
    INSERT INTO brain_fts (rowid, title, body) VALUES (new.seq, new.title, new.body);
END;

-- Source folders. M1b only records them. `enabled` is the consent to read the folder (the reader comes later,
-- and it must stay off until the person turns it on). `status`, `note_count` and `last_sync_at` are for that reader.
CREATE TABLE brain_sources (
    id               TEXT PRIMARY KEY CHECK (length(id) = 36),
    path             TEXT NOT NULL UNIQUE CHECK (length(path) BETWEEN 1 AND 4096),
    enabled          INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    include_documents INTEGER NOT NULL DEFAULT 0 CHECK (include_documents IN (0, 1)),
    status           TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'synced', 'syncing', 'failed', 'missing')),
    note_count       INTEGER NOT NULL DEFAULT 0,
    last_sync_at     INTEGER,
    created_at       INTEGER NOT NULL
) STRICT;
