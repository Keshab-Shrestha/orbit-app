-- Orbit store, schema 7 (ADR-030): usage events. Counts only.
-- One row per provider turn that the proxy saw end on the sidecar WebSocket. A row holds a time, a provider id, a
-- model id, two opaque ids (thread, turn) and five numbers. It never holds a prompt, an answer, a path, a tool
-- argument or any other text. The ids are opaque: they name no file and no person.
-- `UNIQUE (thread_id, turn_id)` makes a replay or a reconnect harmless: the same turn is one row. When the same turn
-- comes again with larger totals, the row keeps the latest (larger) numbers. `at` stays the first time Orbit saw it.
-- `input_tokens` includes the cache numbers (the sidecar contract says so). Uncached input is input - read - write.
-- Rows older than the retention (400 days) are deleted when the store opens and once a day.
CREATE TABLE usage_events (
    id                 INTEGER PRIMARY KEY,
    at                 INTEGER NOT NULL CHECK (at >= 0),
    provider           TEXT NOT NULL CHECK (length(provider) BETWEEN 1 AND 120),
    model              TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
    thread_id          TEXT NOT NULL CHECK (length(thread_id) BETWEEN 1 AND 200),
    turn_id            TEXT NOT NULL CHECK (length(turn_id) BETWEEN 1 AND 200),
    input_tokens       INTEGER NOT NULL CHECK (input_tokens BETWEEN 0 AND 1000000000000),
    output_tokens      INTEGER NOT NULL CHECK (output_tokens BETWEEN 0 AND 1000000000000),
    cache_read_tokens  INTEGER NOT NULL CHECK (cache_read_tokens BETWEEN 0 AND 1000000000000),
    cache_write_tokens INTEGER NOT NULL CHECK (cache_write_tokens BETWEEN 0 AND 1000000000000),
    ok                 INTEGER NOT NULL CHECK (ok IN (0, 1)),
    UNIQUE (thread_id, turn_id)
) STRICT;
CREATE INDEX usage_events_by_time ON usage_events (at);
CREATE INDEX usage_events_by_provider_time ON usage_events (provider, at);
