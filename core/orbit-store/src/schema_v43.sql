-- Only Orbit's suggestions and the user's exclusions live here.
-- agents.skill_ids remains the authoritative ordered list for dispatch.
CREATE TABLE agent_shared_matches(
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    skill_id TEXT NOT NULL CHECK(skill_id LIKE 'user:%'),
    dismissed INTEGER NOT NULL CHECK(dismissed IN (0,1)),
    PRIMARY KEY(agent_id, skill_id)
) STRICT;
