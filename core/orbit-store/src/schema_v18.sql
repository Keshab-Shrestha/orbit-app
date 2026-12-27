-- Orbit store, schema 18 (ADR-086): facts that the owner forgot. Only a number stays (a hash of the normalised text), never the text,
-- so an agent cannot save a forgotten fact again and the text is gone from the file. Forward only.
CREATE TABLE forgotten_facts (
    hash INTEGER PRIMARY KEY
) STRICT;
