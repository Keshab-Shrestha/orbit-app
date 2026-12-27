ALTER TABLE workflow_executions ADD COLUMN cancelled_steps TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(cancelled_steps));
