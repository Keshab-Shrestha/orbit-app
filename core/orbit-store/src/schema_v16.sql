-- Orbit store, schema 16 (ADR-076): what an agent proposes for apps. A proposal changes nothing until the owner approves it on the Apps page.
-- create: name, description, html and can_ask are set. update: the same, with app_id. remove: only app_id. Forward only.
CREATE TABLE app_proposals (
    id          TEXT PRIMARY KEY,
    action      TEXT NOT NULL CHECK (action IN ('create', 'update', 'remove')),
    app_id      TEXT REFERENCES apps (id) ON DELETE CASCADE,
    name        TEXT,
    description TEXT,
    html        TEXT,
    can_ask     INTEGER CHECK (can_ask IS NULL OR can_ask IN (0, 1)),
    created_at  INTEGER NOT NULL,
    CHECK ((action = 'create' AND app_id IS NULL AND name IS NOT NULL AND description IS NOT NULL AND html IS NOT NULL AND can_ask IS NOT NULL)
        OR (action = 'update' AND app_id IS NOT NULL AND name IS NOT NULL AND description IS NOT NULL AND html IS NOT NULL AND can_ask IS NOT NULL)
        OR (action = 'remove' AND app_id IS NOT NULL AND name IS NULL AND description IS NULL AND html IS NULL AND can_ask IS NULL))
) STRICT;
