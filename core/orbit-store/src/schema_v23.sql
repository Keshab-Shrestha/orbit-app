-- ADR-114. The steps a step waits for, as a JSON array of step ids. NULL means "the step before it", so every workflow that exists keeps its order.
ALTER TABLE workflow_steps ADD COLUMN depends_on TEXT CHECK (depends_on IS NULL OR length(depends_on) <= 400);
