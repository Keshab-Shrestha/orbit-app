CREATE TABLE workflow_executions (
    id TEXT PRIMARY KEY,
    workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    occurrence TEXT,
    name TEXT NOT NULL,
    project_id TEXT NOT NULL,
    checkout TEXT,
    steps TEXT NOT NULL CHECK (json_valid(steps)),
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    error TEXT,
    UNIQUE (workflow_id, occurrence)
) STRICT;
CREATE UNIQUE INDEX workflow_open_execution ON workflow_executions(workflow_id) WHERE finished_at IS NULL;

CREATE TABLE workflow_execution_tasks (
    execution_id TEXT NOT NULL REFERENCES workflow_executions(id) ON DELETE CASCADE,
    step INTEGER NOT NULL,
    task_id TEXT NOT NULL UNIQUE,
    PRIMARY KEY (execution_id, step)
) STRICT;
