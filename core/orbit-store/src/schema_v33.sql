-- ADR-181 (S5). Who made an agent: the owner, or the CEO agent at once (with caps). The Agents page lists the agents of the CEO so the owner can remove them.
ALTER TABLE agents ADD COLUMN created_by TEXT NOT NULL DEFAULT 'owner' CHECK (created_by IN ('owner', 'ceo'));
