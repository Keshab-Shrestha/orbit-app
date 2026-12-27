-- Orbit store, schema 13 (ADR-060): content-free timing of a computer step. Two nullable columns in milliseconds. An old row has NULL. Forward only.
-- `driver_ms` is the time in driver calls (the input and the fresh look). `step_ms` is the whole step. No text, no label, no title.
ALTER TABLE computer_audit ADD COLUMN driver_ms INTEGER CHECK (driver_ms IS NULL OR driver_ms BETWEEN 0 AND 86400000);
ALTER TABLE computer_audit ADD COLUMN step_ms INTEGER CHECK (step_ms IS NULL OR step_ms BETWEEN 0 AND 86400000);
