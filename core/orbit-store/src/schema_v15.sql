-- Orbit store, schema 15 (ADR-076): small apps that an agent writes and the window runs in a locked-down web view.
-- One row per app (the whole page is one HTML text) and one row per note that an app keeps. Forward only.
CREATE TABLE apps (
    id          TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 40),
    name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
    description TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 200),
    html        TEXT NOT NULL,
    can_ask     INTEGER NOT NULL CHECK (can_ask IN (0, 1)),
    version     INTEGER NOT NULL CHECK (version >= 1),
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
) STRICT;

CREATE TABLE app_notes (
    app_id TEXT NOT NULL REFERENCES apps (id) ON DELETE CASCADE,
    key    TEXT NOT NULL CHECK (length(key) BETWEEN 1 AND 100),
    value  TEXT NOT NULL,
    PRIMARY KEY (app_id, key)
) STRICT;
