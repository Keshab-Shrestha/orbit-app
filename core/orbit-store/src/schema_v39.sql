-- The dispatch receipt survives restarts and task deletion. A replay never creates a second teammate.
CREATE TABLE agent_assignment_receipts (
    assignment_key TEXT PRIMARY KEY,
    source_agent_id TEXT NOT NULL,
    assigned_agent_id TEXT NOT NULL,
    task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL
) STRICT;
