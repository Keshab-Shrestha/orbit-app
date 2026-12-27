-- Agent proposals: an agent asks for a new global agent. Nothing is made until the owner approves. reports_to is an agent id, checked at propose and at approval.
CREATE TABLE agent_proposals (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    kit TEXT NOT NULL,
    personality TEXT NOT NULL DEFAULT '',
    how_it_works TEXT NOT NULL DEFAULT '',
    rules TEXT NOT NULL DEFAULT '',
    lessons TEXT NOT NULL DEFAULT '',
    reports_to TEXT NULL,
    created_at INTEGER NOT NULL
) STRICT;
