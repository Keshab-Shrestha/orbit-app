-- G1 of the Board design. A task may have a parent task: a manager's task that made it. NULL means "no parent", so every task that exists stays a top task. A deleted parent makes its children top tasks.
ALTER TABLE tasks ADD COLUMN parent_id TEXT REFERENCES tasks (id) ON DELETE SET NULL;
CREATE INDEX tasks_by_parent ON tasks (parent_id);
