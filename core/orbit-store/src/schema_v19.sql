-- Orbit store, schema 19 (ADR-102): a reply draft can name its source message (`source_ref`, for example a Gmail message id).
-- One channel and one `source_ref` give at most one draft, so an agent that reads the same mail twice makes no second draft.
-- A draft that the owner dismissed keeps its row, so it does not come back. A draft without a `source_ref` is not limited. Forward only.
ALTER TABLE reply_drafts ADD COLUMN source_ref TEXT CHECK (source_ref IS NULL OR length(source_ref) BETWEEN 1 AND 200);
CREATE UNIQUE INDEX reply_drafts_by_source ON reply_drafts (channel, source_ref) WHERE source_ref IS NOT NULL;
