-- Orbit store, schema 14 (ADR-061): the owner's switch for the physical takeover stop. One nullable column. NULL means the default, which is ON.
-- A saved 0 turns the stop off. Old rows keep NULL. Forward only.
ALTER TABLE computer_settings ADD COLUMN takeover_stop INTEGER CHECK (takeover_stop IS NULL OR takeover_stop IN (0, 1));
