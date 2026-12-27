-- Orbit store, schema 12 (ADR-058): computer control has no step or time limit by default. 0 means no limit.
-- SQLite cannot change a CHECK, so the table is rebuilt. The owner chose no limits: the saved row becomes 0 and 0. Forward only.
CREATE TABLE computer_settings_new (
    id                       INTEGER PRIMARY KEY CHECK (id = 1),
    enabled                  INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    max_steps                INTEGER NOT NULL DEFAULT 0 CHECK (max_steps BETWEEN 0 AND 1000000),
    max_minutes              INTEGER NOT NULL DEFAULT 0 CHECK (max_minutes BETWEEN 0 AND 100000),
    halt_chord               TEXT NOT NULL DEFAULT 'ctrl+opt+esc' CHECK (length(halt_chord) BETWEEN 1 AND 64),
    typed_text_preview_chars INTEGER NOT NULL DEFAULT 120 CHECK (typed_text_preview_chars BETWEEN 20 AND 500),
    live_input               INTEGER NOT NULL DEFAULT 0 CHECK (live_input IN (0, 1))
) STRICT;
INSERT INTO computer_settings_new (id, enabled, max_steps, max_minutes, halt_chord, typed_text_preview_chars, live_input)
    SELECT id, enabled, 0, 0, halt_chord, typed_text_preview_chars, live_input FROM computer_settings;
DROP TABLE computer_settings;
ALTER TABLE computer_settings_new RENAME TO computer_settings;
