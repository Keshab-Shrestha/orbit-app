-- One Markdown soul text replaces the four soul sections (the old columns stay, inert, written as '').
-- Agent proposals also keep a tier and a department. The old agents.kit column stays (inert, always 'think').
ALTER TABLE agent_souls ADD COLUMN body TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_proposals ADD COLUMN body TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_proposals ADD COLUMN tier TEXT NOT NULL DEFAULT 'agent' CHECK (tier IN ('manager', 'agent'));
ALTER TABLE agent_proposals ADD COLUMN department TEXT NULL;

DROP TRIGGER agent_souls_no_update;
UPDATE agent_souls SET body = rtrim(
    (CASE WHEN personality != '' THEN '## Personality' || char(10) || personality || char(10) || char(10) ELSE '' END) ||
    (CASE WHEN how_it_works != '' THEN '## How it works' || char(10) || how_it_works || char(10) || char(10) ELSE '' END) ||
    (CASE WHEN rules != '' THEN '## Rules' || char(10) || rules || char(10) || char(10) ELSE '' END) ||
    (CASE WHEN lessons != '' THEN '## Lessons' || char(10) || lessons || char(10) || char(10) ELSE '' END), char(10));
CREATE TRIGGER agent_souls_no_update BEFORE UPDATE ON agent_souls
BEGIN
    SELECT RAISE(ABORT, 'soul versions are append-only');
END;

UPDATE agent_proposals SET body = rtrim(
    (CASE WHEN personality != '' THEN '## Personality' || char(10) || personality || char(10) || char(10) ELSE '' END) ||
    (CASE WHEN how_it_works != '' THEN '## How it works' || char(10) || how_it_works || char(10) || char(10) ELSE '' END) ||
    (CASE WHEN rules != '' THEN '## Rules' || char(10) || rules || char(10) || char(10) ELSE '' END) ||
    (CASE WHEN lessons != '' THEN '## Lessons' || char(10) || lessons || char(10) || char(10) ELSE '' END), char(10));
