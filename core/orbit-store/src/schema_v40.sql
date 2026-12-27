ALTER TABLE workflow_executions ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0,1));
ALTER TABLE workflow_executions ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
