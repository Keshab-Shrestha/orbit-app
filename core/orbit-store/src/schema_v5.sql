-- Orbit store, schema 5: Orbit-owned data that sits next to data that other owners keep.
-- Projects live in the sidecar. Orbit keeps only its own notes about a project (sources, remote address).
-- Skills live on disk. Which agent uses a skill is `agents.skill_ids` (schema 1). Nothing here copies a skill.
-- Plugins (MCP servers) have no other owner yet: Orbit keeps the definition. No env value is stored.
CREATE TABLE project_meta (
    project_id TEXT PRIMARY KEY CHECK (length(project_id) BETWEEN 1 AND 128),
    remote_url TEXT CHECK (remote_url IS NULL OR length(remote_url) BETWEEN 1 AND 1024),
    updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE project_sources (
    project_id TEXT NOT NULL REFERENCES project_meta (project_id) ON DELETE CASCADE,
    position   INTEGER NOT NULL CHECK (position BETWEEN 0 AND 19),
    path       TEXT NOT NULL CHECK (length(path) BETWEEN 1 AND 1024),
    PRIMARY KEY (project_id, position),
    UNIQUE (project_id, path)
) STRICT, WITHOUT ROWID;

CREATE TABLE plugins (
    id         TEXT PRIMARY KEY CHECK (length(id) = 36),
    kind       TEXT NOT NULL CHECK (kind IN ('mcp', 'skill-pack')),
    name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 240),
    source     TEXT NOT NULL CHECK (length(source) BETWEEN 1 AND 1024),
    enabled    INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    trusted    INTEGER NOT NULL DEFAULT 0 CHECK (trusted IN (0, 1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX plugins_name_nocase ON plugins (name COLLATE NOCASE);

CREATE TABLE plugin_agents (
    plugin_id TEXT NOT NULL REFERENCES plugins (id) ON DELETE CASCADE,
    agent_id  TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
    PRIMARY KEY (plugin_id, agent_id)
) STRICT, WITHOUT ROWID;
