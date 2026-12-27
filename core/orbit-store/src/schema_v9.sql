-- Orbit store, schema 9 (ADR-035): the Router allows a whole provider and rules can name a tier.
-- Forward only. Existing rows keep their meaning: no provider is `allow_all`, every allow row counts as reviewed,
-- and every rule targets a model. Ids, enums, numbers and model names only. Nothing else is stored here.

-- A provider with `allow_all = 1` allows every model that it advertises (also a model first seen later), except a model
-- with a `router_allow` row where `blocked = 1` or `enabled = 0`. A model without a row counts as tier 'standard',
-- not reviewed. `enabled = 0` turns the grant off. The explicit `router_allow` rows do not depend on this table.
CREATE TABLE router_allow_providers (
    provider  TEXT PRIMARY KEY CHECK (length(provider) BETWEEN 1 AND 120),
    allow_all INTEGER NOT NULL DEFAULT 0 CHECK (allow_all IN (0, 1)),
    enabled   INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1))
) STRICT;

-- `reviewed`: the owner looked at the tier of the model. A model that is not reviewed is never picked by a light or deep
-- tier rule. `blocked`: never choose it, also when its provider is `allow_all`. `pref_order`: lower first.
ALTER TABLE router_allow ADD COLUMN reviewed INTEGER NOT NULL DEFAULT 1 CHECK (reviewed IN (0, 1));
ALTER TABLE router_allow ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0 CHECK (blocked IN (0, 1));
ALTER TABLE router_allow ADD COLUMN pref_order INTEGER NOT NULL DEFAULT 0 CHECK (pref_order BETWEEN 0 AND 1000000);
UPDATE router_allow SET pref_order = MIN(rowid, 1000000);

-- Rebuild `router_rules`: the old CHECK rules need a model for every target. A tier rule has `a_tier`, an optional
-- `a_provider` and no `a_model`. The fallbacks hold a foreign key to the rules, so they go out first and come back after.
CREATE TABLE router_rule_fallbacks_old AS SELECT rule_id, position, provider, model, effort FROM router_rule_fallbacks;
DROP TABLE router_rule_fallbacks;

CREATE TABLE router_rules_new (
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
    a_tier             TEXT CHECK (a_tier IN ('light', 'standard', 'deep')),
    target_kind        TEXT NOT NULL DEFAULT 'model' CHECK (target_kind IN ('model', 'tier')),
    -- A model rule: provider and model come together and there is no tier. A tier rule: a tier, no model.
    CHECK (target_kind = 'tier' OR ((a_provider IS NULL) = (a_model IS NULL) AND a_tier IS NULL)),
    CHECK (target_kind <> 'tier' OR (a_model IS NULL AND a_tier IS NOT NULL AND action IN ('use', 'ask'))),
    CHECK (action <> 'use' OR target_kind = 'tier' OR a_provider IS NOT NULL),
    CHECK (action NOT IN ('keep', 'deny') OR (a_provider IS NULL AND a_effort IS NULL))
) STRICT;
INSERT INTO router_rules_new (id, position, enabled, name, m_category, m_agent_id, m_kit, m_budget_state, m_min_prompt_chars,
                              action, a_provider, a_model, a_effort, is_default)
SELECT id, position, enabled, name, m_category, m_agent_id, m_kit, m_budget_state, m_min_prompt_chars,
       action, a_provider, a_model, a_effort, is_default
FROM router_rules;
DROP TABLE router_rules;
ALTER TABLE router_rules_new RENAME TO router_rules;
CREATE UNIQUE INDEX router_rules_one_default ON router_rules (is_default) WHERE is_default = 1;

CREATE TABLE router_rule_fallbacks (
    rule_id  TEXT NOT NULL REFERENCES router_rules (id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 1),
    provider TEXT NOT NULL CHECK (length(provider) BETWEEN 1 AND 120),
    model    TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
    effort   TEXT CHECK (effort IN ('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max')),
    PRIMARY KEY (rule_id, position)
) STRICT;
INSERT INTO router_rule_fallbacks (rule_id, position, provider, model, effort)
SELECT rule_id, position, provider, model, effort FROM router_rule_fallbacks_old;
DROP TABLE router_rule_fallbacks_old;

-- Rebuild `router_decisions`: the reason codes `tier_match` and `tier_no_candidate` are new.
CREATE TABLE router_decisions_new (
    id            INTEGER PRIMARY KEY,
    at            INTEGER NOT NULL CHECK (at >= 0),
    thread_id     TEXT NOT NULL CHECK (length(thread_id) BETWEEN 1 AND 200),
    run_id        TEXT CHECK (length(run_id) BETWEEN 1 AND 200),
    agent_id      TEXT CHECK (length(agent_id) BETWEEN 1 AND 128),
    category      TEXT NOT NULL CHECK (length(category) BETWEEN 1 AND 40),
    rule_id       TEXT CHECK (length(rule_id) = 36),
    rule_pos      INTEGER CHECK (rule_pos >= 1),
    outcome       TEXT NOT NULL CHECK (outcome IN ('keep', 'override', 'ask', 'deny', 'unavailable', 'observed')),
    reason_code   TEXT NOT NULL CHECK (reason_code IN ('rule_match', 'rule_keep', 'pinned_kept', 'not_in_allow_list', 'provider_not_ready', 'fallback_used', 'budget_soft', 'budget_hard_ask', 'budget_hard_block', 'router_off', 'tier_match', 'tier_no_candidate')),
    budget_id     INTEGER,
    budget_state  TEXT NOT NULL DEFAULT 'ok' CHECK (budget_state IN ('ok', 'warn', 'hard')),
    from_provider TEXT NOT NULL CHECK (length(from_provider) BETWEEN 1 AND 120),
    from_model    TEXT NOT NULL CHECK (length(from_model) BETWEEN 1 AND 200),
    from_effort   TEXT CHECK (length(from_effort) BETWEEN 1 AND 40),
    to_provider   TEXT NOT NULL CHECK (length(to_provider) BETWEEN 1 AND 120),
    to_model      TEXT NOT NULL CHECK (length(to_model) BETWEEN 1 AND 200),
    to_effort     TEXT CHECK (length(to_effort) BETWEEN 1 AND 40),
    owner_choice  TEXT CHECK (length(owner_choice) BETWEEN 1 AND 40)
) STRICT;
INSERT INTO router_decisions_new
SELECT id, at, thread_id, run_id, agent_id, category, rule_id, rule_pos, outcome, reason_code, budget_id, budget_state,
       from_provider, from_model, from_effort, to_provider, to_model, to_effort, owner_choice
FROM router_decisions;
DROP TABLE router_decisions;
ALTER TABLE router_decisions_new RENAME TO router_decisions;
CREATE INDEX router_decisions_by_time ON router_decisions (at);
CREATE INDEX router_decisions_by_thread ON router_decisions (thread_id);
CREATE INDEX router_decisions_by_category ON router_decisions (category, id);
