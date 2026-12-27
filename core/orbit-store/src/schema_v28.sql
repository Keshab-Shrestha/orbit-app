-- Each agent has a capacity: how many task runs of that agent may be active at the same time.
ALTER TABLE agents ADD COLUMN max_runs INTEGER NOT NULL DEFAULT 3 CHECK (max_runs BETWEEN 1 AND 10);
