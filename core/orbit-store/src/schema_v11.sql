-- Orbit store, schema 11 (ADR-053): the live input switch of computer control. Off by default. Forward only.
ALTER TABLE computer_settings ADD COLUMN live_input INTEGER NOT NULL DEFAULT 0 CHECK (live_input IN (0, 1));
