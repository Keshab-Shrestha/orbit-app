-- A manager proposal may include the first worker. Both are reviewed together.
ALTER TABLE agent_proposals ADD COLUMN worker TEXT CHECK (worker IS NULL OR json_valid(worker));
