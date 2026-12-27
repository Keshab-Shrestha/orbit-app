-- Orbit store, schema 10 (ADR-037): computer control settings and a content-free audit log.
-- Forward only. The audit holds the action kind, the app name, the decision word and its code, and the effect word.
-- It never holds typed text, element labels, window titles or the goal.

-- One row (id = 1). Control is off until the owner turns it on. The bounds repeat the checks of the store API.
CREATE TABLE computer_settings (
    id                       INTEGER PRIMARY KEY CHECK (id = 1),
    enabled                  INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    max_steps                INTEGER NOT NULL DEFAULT 40 CHECK (max_steps BETWEEN 1 AND 200),
    max_minutes              INTEGER NOT NULL DEFAULT 10 CHECK (max_minutes BETWEEN 1 AND 60),
    halt_chord               TEXT NOT NULL DEFAULT 'ctrl+opt+esc' CHECK (length(halt_chord) BETWEEN 1 AND 64),
    typed_text_preview_chars INTEGER NOT NULL DEFAULT 120 CHECK (typed_text_preview_chars BETWEEN 20 AND 500)
) STRICT;
INSERT INTO computer_settings (id) VALUES (1);

CREATE TABLE computer_audit (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    at          INTEGER NOT NULL,
    session_id  TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 64),
    step        INTEGER NOT NULL CHECK (step >= 0),
    action_kind TEXT NOT NULL CHECK (length(action_kind) BETWEEN 1 AND 20),
    app_name    TEXT CHECK (length(app_name) BETWEEN 1 AND 64),
    verdict     TEXT NOT NULL CHECK (verdict IN ('allowed', 'owner_allowed', 'owner_declined', 'no_answer', 'denied', 'driver_failed')),
    code        TEXT NOT NULL CHECK (length(code) BETWEEN 1 AND 40),
    effect      TEXT CHECK (effect IN ('confirmed', 'partial', 'unverifiable', 'suspected_noop', 'refused', 'dry_run'))
) STRICT;
CREATE INDEX computer_audit_at ON computer_audit (at);
