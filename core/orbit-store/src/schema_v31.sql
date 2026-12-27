-- Orbit store, schema 31 (ADR-151): versions of an artifact (an app). Every create and every update keeps one row.
-- The store keeps the last 20 versions of each app. apps.version stays the current number and only grows. Forward only.
CREATE TABLE app_versions (
    app_id      TEXT NOT NULL REFERENCES apps (id) ON DELETE CASCADE,
    version     INTEGER NOT NULL CHECK (version >= 1),
    name        TEXT NOT NULL,
    description TEXT NOT NULL,
    html        TEXT NOT NULL,
    can_ask     INTEGER NOT NULL CHECK (can_ask IN (0, 1)),
    saved_at    INTEGER NOT NULL,
    source      TEXT NOT NULL CHECK (source IN ('agent', 'restore', 'owner')),
    PRIMARY KEY (app_id, version)
) STRICT, WITHOUT ROWID;

-- Every app that exists now gets one row for its current version.
INSERT INTO app_versions (app_id, version, name, description, html, can_ask, saved_at, source)
SELECT id, version, name, description, html, can_ask, updated_at, 'agent' FROM apps;
