-- Orbit store, schema 8 (ADR-034): the Router. The owner's rules that choose a model at the start of a thread or run.
-- Step 1 stores the rules and the log. Nothing calls the router yet, so no chat, run or model changes.
-- Every table holds ids, enums, numbers and model names. No prompt, answer, path or tool argument is ever stored here.
-- `router_decisions` is written by a later step only. No route writes it.

-- One row (id 1). The mode starts as `off`: the router changes nothing.
CREATE TABLE router_settings (
    id                 INTEGER PRIMARY KEY CHECK (id = 1),
    mode               TEXT NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'observe', 'enforce')),
    -- The owner's UTC offset in minutes. The core has no time zone data, so budget days use this number.
    tz_offset_min      INTEGER NOT NULL DEFAULT 0 CHECK (tz_offset_min BETWEEN -840 AND 840),
    log_retention_days INTEGER NOT NULL DEFAULT 90 CHECK (log_retention_days BETWEEN 1 AND 400)
) STRICT;
INSERT INTO router_settings (id) VALUES (1);

-- The only models the router may choose. A model that is not here is never chosen.
-- `tier` is a label for the owner. `max_effort` caps the effort that a rule can ask for (NULL means no cap).
CREATE TABLE router_allow (
    provider   TEXT NOT NULL CHECK (length(provider) BETWEEN 1 AND 120),
    model      TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
    tier       TEXT NOT NULL DEFAULT 'standard' CHECK (tier IN ('light', 'standard', 'deep')),
    max_effort TEXT CHECK (max_effort IN ('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max')),
    enabled    INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    PRIMARY KEY (provider, model)
) STRICT;

-- Ordered rules. The first enabled rule that matches decides. A NULL matcher matches everything.
-- `is_default` marks the one last rule that keeps the current model. It cannot be deleted, moved or turned off.
CREATE TABLE router_rules (
    id                 TEXT PRIMARY KEY CHECK (length(id) = 36),
    position           INTEGER NOT NULL CHECK (position >= 1),
    enabled            INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    name               TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    m_category         TEXT CHECK (length(m_category) BETWEEN 1 AND 40),
    m_agent_id         TEXT CHECK (length(m_agent_id) BETWEEN 1 AND 128),
    m_kit              TEXT CHECK (length(m_kit) BETWEEN 1 AND 40),
    m_budget_state     TEXT CHECK (m_budget_state IN ('ok', 'warn', 'hard')),
    m_min_prompt_chars INTEGER CHECK (m_min_prompt_chars BETWEEN 1 AND 10000000),
    action             TEXT NOT NULL CHECK (action IN ('use', 'keep', 'ask', 'deny')),
    a_provider         TEXT CHECK (length(a_provider) BETWEEN 1 AND 120),
    a_model            TEXT CHECK (length(a_model) BETWEEN 1 AND 200),
    a_effort           TEXT CHECK (a_effort IN ('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max')),
    is_default         INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
    -- `use` needs a target. `ask` may name one. `keep` and `deny` name none. A target has a provider and a model.
    CHECK ((a_provider IS NULL) = (a_model IS NULL)),
    CHECK (action <> 'use' OR a_provider IS NOT NULL),
    CHECK (action NOT IN ('keep', 'deny') OR (a_provider IS NULL AND a_effort IS NULL))
) STRICT;
CREATE UNIQUE INDEX router_rules_one_default ON router_rules (is_default) WHERE is_default = 1;
INSERT INTO router_rules (id, position, enabled, name, action, is_default)
VALUES ('00000000-0000-4000-8000-000000000001', 1, 1, 'Keep the current model', 'keep', 1);

-- Other models that a `use` rule may try when its own provider is not ready. For availability only.
CREATE TABLE router_rule_fallbacks (
    rule_id  TEXT NOT NULL REFERENCES router_rules (id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 1),
    provider TEXT NOT NULL CHECK (length(provider) BETWEEN 1 AND 120),
    model    TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
    effort   TEXT CHECK (effort IN ('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max')),
    PRIMARY KEY (rule_id, position)
) STRICT;

-- Limits of new tokens (fresh input plus output, cache reads left out) for one scope and one period.
CREATE TABLE router_budgets (
    id                INTEGER PRIMARY KEY,
    enabled           INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    scope_kind        TEXT NOT NULL CHECK (scope_kind IN ('all', 'provider', 'model', 'category', 'agent')),
    scope_value       TEXT CHECK (length(scope_value) BETWEEN 1 AND 200),
    period            TEXT NOT NULL CHECK (period IN ('day', 'week')),
    limit_new_tokens  INTEGER NOT NULL CHECK (limit_new_tokens BETWEEN 1 AND 1000000000000),
    soft_pct          INTEGER NOT NULL DEFAULT 80 CHECK (soft_pct BETWEEN 1 AND 100),
    on_hard           TEXT NOT NULL DEFAULT 'ask' CHECK (on_hard IN ('ask', 'block')),
    CHECK ((scope_kind = 'all') = (scope_value IS NULL))
) STRICT;

-- The log of choices. Ids, enums and model names only. `agent_id` is here so an agent budget can join usage to a decision.
-- A row is never an input to a decision. Rows older than `log_retention_days` go when the store opens.
CREATE TABLE router_decisions (
    id            INTEGER PRIMARY KEY,
    at            INTEGER NOT NULL CHECK (at >= 0),
    thread_id     TEXT NOT NULL CHECK (length(thread_id) BETWEEN 1 AND 200),
    run_id        TEXT CHECK (length(run_id) BETWEEN 1 AND 200),
    agent_id      TEXT CHECK (length(agent_id) BETWEEN 1 AND 128),
    category      TEXT NOT NULL CHECK (length(category) BETWEEN 1 AND 40),
    rule_id       TEXT CHECK (length(rule_id) = 36),
    rule_pos      INTEGER CHECK (rule_pos >= 1),
    outcome       TEXT NOT NULL CHECK (outcome IN ('keep', 'override', 'ask', 'deny', 'unavailable', 'observed')),
    reason_code   TEXT NOT NULL CHECK (reason_code IN ('rule_match', 'rule_keep', 'pinned_kept', 'not_in_allow_list', 'provider_not_ready', 'fallback_used', 'budget_soft', 'budget_hard_ask', 'budget_hard_block', 'router_off')),
    budget_id     INTEGER,
    budget_state  TEXT NOT NULL DEFAULT 'ok' CHECK (budget_state IN ('ok', 'warn', 'hard')),
    from_provider TEXT NOT NULL CHECK (length(from_provider) BETWEEN 1 AND 120),
    from_model    TEXT NOT NULL CHECK (length(from_model) BETWEEN 1 AND 200),
    from_effort   TEXT CHECK (length(from_effort) BETWEEN 1 AND 40),
    to_provider   TEXT NOT NULL CHECK (length(to_provider) BETWEEN 1 AND 120),
    to_model      TEXT NOT NULL CHECK (length(to_model) BETWEEN 1 AND 200),
    to_effort     TEXT CHECK (length(to_effort) BETWEEN 1 AND 40),
    -- What the owner chose on an approval card. A later step sets it.
    owner_choice  TEXT CHECK (length(owner_choice) BETWEEN 1 AND 40)
) STRICT;
CREATE INDEX router_decisions_by_time ON router_decisions (at);
CREATE INDEX router_decisions_by_thread ON router_decisions (thread_id);
CREATE INDEX router_decisions_by_category ON router_decisions (category, id);
