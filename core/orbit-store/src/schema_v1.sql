-- Orbit store, schema 1: agents, soul versions, tasks, task events.
-- Ids are UUID text. Times are epoch milliseconds. JSON columns hold arrays of strings.
CREATE TABLE agents (
    id            TEXT PRIMARY KEY CHECK (length(id) = 36),
    name          TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 400),
    role          TEXT NOT NULL,
    kit           TEXT NOT NULL CHECK (kit IN ('research', 'folders', 'think')),
    status        TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'working', 'paused', 'failed')),
    model         TEXT,
    reports_to    TEXT REFERENCES agents (id) ON DELETE SET NULL,
    plan_first    INTEGER NOT NULL DEFAULT 0 CHECK (plan_first IN (0, 1)),
    browser       INTEGER NOT NULL DEFAULT 0 CHECK (browser IN (0, 1)),
    folder_grants TEXT NOT NULL DEFAULT '[]',
    skill_ids     TEXT NOT NULL DEFAULT '[]',
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
) STRICT;

-- Append-only: a save of the soul adds a row. The newest version is the current soul.
CREATE TABLE agent_souls (
    agent_id     TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
    version      INTEGER NOT NULL CHECK (version >= 1),
    personality  TEXT NOT NULL,
    how_it_works TEXT NOT NULL,
    rules        TEXT NOT NULL,
    lessons      TEXT NOT NULL,
    saved_at     INTEGER NOT NULL,
    PRIMARY KEY (agent_id, version)
) STRICT, WITHOUT ROWID;

CREATE TRIGGER agent_souls_no_update BEFORE UPDATE ON agent_souls
BEGIN
    SELECT RAISE(ABORT, 'soul versions are append-only');
END;

CREATE TABLE tasks (
    id         TEXT PRIMARY KEY CHECK (length(id) = 36),
    title      TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 800),
    detail     TEXT NOT NULL DEFAULT '',
    agent_id   TEXT REFERENCES agents (id) ON DELETE SET NULL,
    state      TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'needs-you', 'held', 'done', 'failed')),
    labels     TEXT NOT NULL DEFAULT '[]',
    plan_id    TEXT,
    rating     INTEGER CHECK (rating BETWEEN 1 AND 5),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX tasks_by_agent ON tasks (agent_id);

CREATE TABLE task_events (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
    at      INTEGER NOT NULL,
    kind    TEXT NOT NULL CHECK (kind IN ('log', 'note', 'state')),
    text    TEXT NOT NULL
) STRICT;
CREATE INDEX task_events_by_task ON task_events (task_id, id);
