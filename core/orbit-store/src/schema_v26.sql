-- Agent tier and department: labels for the org canvas. Old agents get tier 'agent'. At most one agent is the CEO.
ALTER TABLE agents ADD COLUMN tier TEXT NOT NULL DEFAULT 'agent' CHECK (tier IN ('ceo', 'manager', 'agent'));
ALTER TABLE agents ADD COLUMN department TEXT CHECK (department IS NULL OR length(department) BETWEEN 1 AND 40);
CREATE UNIQUE INDEX agents_one_ceo ON agents (tier) WHERE tier = 'ceo';
