-- Orbit store, schema 4: automations (workflows, routines, run records) and plans (M1d-1, ADR-026).
-- The store keeps definitions and run records. No scheduler and no runner exist yet (a later capability).
-- Ids are UUID text. Times are epoch milliseconds. A step or a portion that names an agent keeps its row when
-- the agent is deleted and loses the link (ON DELETE SET NULL), like a task.

CREATE TABLE workflows (
    id            TEXT PRIMARY KEY CHECK (length(id) = 36),
    name          TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 800),
    enabled       INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    trigger_kind  TEXT NOT NULL CHECK (trigger_kind IN ('manual', 'schedule', 'event')),
    -- `schedule`: the one text the picker writes (ADR-013). `event`: the event name. `manual`: null.
    trigger_value TEXT,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    CHECK (
        (trigger_kind = 'manual' AND trigger_value IS NULL)
        OR (trigger_kind <> 'manual' AND length(trigger_value) BETWEEN 1 AND 200)
    )
) STRICT;

-- At most 8 steps: the position check is the limit. `step_id` is the id the canvas uses ("s1", "s2", ...).
CREATE TABLE workflow_steps (
    workflow_id TEXT NOT NULL REFERENCES workflows (id) ON DELETE CASCADE,
    step_id     TEXT NOT NULL CHECK (length(step_id) BETWEEN 1 AND 40),
    position    INTEGER NOT NULL CHECK (position BETWEEN 0 AND 7),
    agent_id    TEXT REFERENCES agents (id) ON DELETE SET NULL,
    prompt      TEXT NOT NULL,
    PRIMARY KEY (workflow_id, step_id),
    UNIQUE (workflow_id, position)
) STRICT, WITHOUT ROWID;
CREATE INDEX workflow_steps_by_agent ON workflow_steps (agent_id);

-- Canvas position per node. `node_id` is a step id or "trigger".
CREATE TABLE workflow_nodes (
    workflow_id TEXT NOT NULL REFERENCES workflows (id) ON DELETE CASCADE,
    node_id     TEXT NOT NULL CHECK (length(node_id) BETWEEN 1 AND 40),
    x           REAL NOT NULL CHECK (x BETWEEN -100000 AND 100000),
    y           REAL NOT NULL CHECK (y BETWEEN -100000 AND 100000),
    PRIMARY KEY (workflow_id, node_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE routines (
    id         TEXT PRIMARY KEY CHECK (length(id) = 36),
    name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 800),
    schedule   TEXT NOT NULL CHECK (length(schedule) BETWEEN 1 AND 200),
    agent_id   TEXT REFERENCES agents (id) ON DELETE SET NULL,
    prompt     TEXT NOT NULL,
    paused     INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX routines_by_agent ON routines (agent_id);

-- One finished run of a workflow or of a routine. Only a runner writes here (later). Nothing writes it now.
CREATE TABLE automation_runs (
    id          TEXT PRIMARY KEY CHECK (length(id) = 36),
    workflow_id TEXT REFERENCES workflows (id) ON DELETE CASCADE,
    routine_id  TEXT REFERENCES routines (id) ON DELETE CASCADE,
    started_at  INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
    result      TEXT NOT NULL CHECK (result IN ('ok', 'failed', 'skipped')),
    CHECK ((workflow_id IS NULL) <> (routine_id IS NULL))
) STRICT;
CREATE INDEX automation_runs_by_workflow ON automation_runs (workflow_id, started_at);
CREATE INDEX automation_runs_by_routine ON automation_runs (routine_id, started_at);

-- A goal that an agent split into portions. Only the store crate makes a plan (the planner, later).
CREATE TABLE plans (
    id         TEXT PRIMARY KEY CHECK (length(id) = 36),
    goal       TEXT NOT NULL CHECK (length(goal) BETWEEN 1 AND 8000),
    state      TEXT NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed', 'approved', 'rejected', 'dismissed', 'done')),
    created_at INTEGER NOT NULL,
    decided_at INTEGER
) STRICT;

-- `task_id` is set when an approve makes the task. The status of a portion comes from that task.
CREATE TABLE plan_portions (
    id       TEXT PRIMARY KEY CHECK (length(id) = 36),
    plan_id  TEXT NOT NULL REFERENCES plans (id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 29),
    agent_id TEXT REFERENCES agents (id) ON DELETE SET NULL,
    title    TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 800),
    note     TEXT,
    task_id  TEXT REFERENCES tasks (id) ON DELETE SET NULL,
    UNIQUE (plan_id, position)
) STRICT;
CREATE INDEX plan_portions_by_agent ON plan_portions (agent_id);
CREATE INDEX plan_portions_by_task ON plan_portions (task_id);
