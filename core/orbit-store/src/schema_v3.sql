-- Orbit store, schema 3: the read-only reader of source folders (M1c, ADR-025).
-- A document row is a copy of a Markdown or text file of an enabled source folder. Orbit never writes the file.
-- Disabling or removing the source deletes every row here (a real delete: the connection runs with secure_delete).

ALTER TABLE brain_sources ADD COLUMN skipped_count INTEGER NOT NULL DEFAULT 0;
-- A code only, never a path or a text: `path_not_found`, `path_not_accessible`, `path_too_broad`, `internal`.
ALTER TABLE brain_sources ADD COLUMN error_code TEXT;

-- Keyed by (source, relative path). `seq` is the stable key of the full-text index.
CREATE TABLE brain_documents (
    seq       INTEGER PRIMARY KEY AUTOINCREMENT,
    id        TEXT NOT NULL UNIQUE CHECK (length(id) = 36),
    source_id TEXT NOT NULL REFERENCES brain_sources (id) ON DELETE CASCADE,
    rel_path  TEXT NOT NULL CHECK (length(rel_path) BETWEEN 1 AND 4096),
    size      INTEGER NOT NULL,
    mtime_ms  INTEGER NOT NULL,
    hash      TEXT NOT NULL,
    title     TEXT NOT NULL,
    tags      TEXT NOT NULL DEFAULT '',
    body      TEXT NOT NULL,
    UNIQUE (source_id, rel_path)
) STRICT;

-- `wiki`: the title in `[[Title]]`. `path`: the normalised relative path of a Markdown link to a local .md file.
CREATE TABLE brain_doc_links (
    doc_seq INTEGER NOT NULL REFERENCES brain_documents (seq) ON DELETE CASCADE,
    kind    TEXT NOT NULL CHECK (kind IN ('wiki', 'path')),
    target  TEXT NOT NULL
) STRICT;
CREATE INDEX brain_doc_links_by_doc ON brain_doc_links (doc_seq);

CREATE VIRTUAL TABLE brain_doc_fts USING fts5 (
    title, tags, body, content = 'brain_documents', content_rowid = 'seq', tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER brain_documents_ai AFTER INSERT ON brain_documents BEGIN
    INSERT INTO brain_doc_fts (rowid, title, tags, body) VALUES (new.seq, new.title, new.tags, new.body);
END;
CREATE TRIGGER brain_documents_ad AFTER DELETE ON brain_documents BEGIN
    INSERT INTO brain_doc_fts (brain_doc_fts, rowid, title, tags, body) VALUES ('delete', old.seq, old.title, old.tags, old.body);
END;
-- Only a change of the indexed text touches the index (a new mtime alone does not).
CREATE TRIGGER brain_documents_au AFTER UPDATE OF title, tags, body ON brain_documents BEGIN
    INSERT INTO brain_doc_fts (brain_doc_fts, rowid, title, tags, body) VALUES ('delete', old.seq, old.title, old.tags, old.body);
    INSERT INTO brain_doc_fts (rowid, title, tags, body) VALUES (new.seq, new.title, new.tags, new.body);
END;
