-- Orbit store, schema 32 (ADR-177): the kind of an artifact (an app). `html` runs in the locked box. `markdown` and `svg` are shown and never run.
-- Every artifact and every kept version that exists now is `html`. The text of every kind stays in the `html` column. Forward only.
ALTER TABLE apps ADD COLUMN kind TEXT NOT NULL DEFAULT 'html' CHECK (kind IN ('html', 'markdown', 'svg'));
ALTER TABLE app_versions ADD COLUMN kind TEXT NOT NULL DEFAULT 'html' CHECK (kind IN ('html', 'markdown', 'svg'));
