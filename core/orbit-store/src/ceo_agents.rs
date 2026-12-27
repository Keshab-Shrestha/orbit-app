//! ADR-181 (S5). The CEO makes an agent at once, with no approval of the owner, inside hard limits. The owner turns the power on by making a CEO
//! agent (the tier `ceo`). The rules are in this code and not in the model: the soul must not look like a secret, the name is free, the new agent
//! reports to a manager or to the CEO, and the CEO has made fewer than [`MAX_CEO_AGENTS`] agents. The new agent has no model, no browser, no
//! folders and no skills: the owner grants them later. Every agent of the CEO carries `created_by = 'ceo'`, so the owner can list and remove it.
use crate::{
    Change, ChangeKind, Collection, Error, Result, Store,
    agent_proposals::NewAgentProposal,
    agents::{Agent, AgentTier, CheckedAgent, NewAgent, insert_agent, load},
    memory_auto::looks_secret,
};
use crate::skill_files::{NewOwnSkill, OwnSkill, count_ceo_skills, create_own_skill, delete_own_skill, get_own_skill, mark_ceo_skill};
use crate::time::now_ms;
use rusqlite::OptionalExtension;

/// The most agents that the CEO may have made. The owner removes some to make room, or approves proposals as before.
pub const MAX_CEO_AGENTS: usize = 20;
/// ADR-181 (S5b). The most own skills that the CEO may have made, and the longest text of one of them.
pub const MAX_CEO_SKILLS: usize = 20;
pub const MAX_CEO_SKILL_BYTES: usize = 20 * 1024;

impl Store {
    /// Make an agent for the CEO now. `Ok(None)` means the CEO may not make it now (no CEO agent exists, or the limit is reached): the caller
    /// then makes a proposal for the owner. An error means the input broke a rule: nothing is made and a proposal would break the same rule.
    pub fn ceo_create_agent(&self, new: NewAgentProposal) -> Result<Option<Agent>> {
        if new.tier == Some(AgentTier::Ceo) {
            return Err(Error::invalid("tier", "an agent made by the CEO cannot be the CEO"));
        }
        let tier = new.tier.unwrap_or(AgentTier::Agent);
        let checked =
            NewAgent { name: new.name, role: new.role, reports_to: None, soul: new.soul, tier: Some(tier), department: new.department, max_runs: None }.checked()?;
        if looks_secret(&checked.soul) || looks_secret(&checked.role) {
            return Err(Error::invalid("soul", "the soul or the role looks like it holds a secret (a password, a key or a token). Leave the secret out"));
        }
        let agent = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let Some(ceo) = tx.query_row("SELECT id FROM agents WHERE tier = 'ceo'", [], |r| r.get::<_, String>(0)).optional()? else {
                return Ok(None);
            };
            let made: i64 = tx.query_row("SELECT COUNT(*) FROM agents WHERE created_by = 'ceo'", [], |r| r.get(0))?;
            if usize::try_from(made).unwrap_or(usize::MAX) >= MAX_CEO_AGENTS {
                return Ok(None);
            }
            // A manager with no named manager reports to the CEO. An agent must name its manager.
            let reports_to = match (new.reports_to, tier) {
                (Some(manager), _) => manager,
                (None, AgentTier::Manager) => ceo,
                (None, _) => return Err(Error::invalid("reportsTo", "an agent made by the CEO must report to a manager")),
            };
            let manager_tier: Option<String> = tx.query_row("SELECT tier FROM agents WHERE id = ?1", [&reports_to], |r| r.get(0)).optional()?;
            match manager_tier.as_deref() {
                Some("manager" | "ceo") => {}
                Some(_) => return Err(Error::invalid("reportsTo", "an agent made by the CEO reports to a manager or to the CEO")),
                None => return Err(Error::invalid("reportsTo", "no agent has this id")),
            }
            let agent_id = insert_agent(&tx, &CheckedAgent { reports_to: Some(reports_to), ..checked })?;
            tx.execute("UPDATE agents SET created_by = 'ceo' WHERE id = ?1", [&agent_id])?;
            let undo = self.files_write(&tx, &agent_id, true)?;
            if let Err(err) = tx.commit() {
                self.files_undo(undo);
                return Err(err.into());
            }
            load(&conn, &agent_id)?
        };
        self.emit(vec![Change::new(Collection::Agents, &agent.id, ChangeKind::Created)]);
        Ok(Some(agent))
    }

    /// ADR-181 (S5b). Make an own skill for the CEO now. `Ok(None)` means not now: no CEO agent exists, or the CEO has made [`MAX_CEO_SKILLS`] skills.
    /// An error means the input broke a rule: nothing is made. The text must not look like a secret and is at most [`MAX_CEO_SKILL_BYTES`].
    /// The skill is the same file as an own skill of the owner, plus a `CEO.json` marker, so the owner can list and delete it. It is not given to any agent:
    /// the owner grants a skill to an agent.
    pub fn ceo_create_skill(&self, input: NewOwnSkill) -> Result<Option<OwnSkill>> {
        if looks_secret(&input.name) || looks_secret(&input.description) || looks_secret(&input.body) {
            return Err(Error::invalid("body", "the skill looks like it holds a secret (a password, a key or a token). Leave the secret out"));
        }
        if input.body.len() > MAX_CEO_SKILL_BYTES {
            return Err(Error::invalid("body", format!("a skill made by the CEO is at most {} KB", MAX_CEO_SKILL_BYTES / 1024)));
        }
        // One step: the lock keeps two calls from passing the limit together.
        let conn = self.lock();
        let has_ceo: bool = conn.query_row("SELECT EXISTS (SELECT 1 FROM agents WHERE tier = 'ceo')", [], |r| r.get(0))?;
        if !has_ceo {
            return Ok(None);
        }
        let root = self.skills_root();
        if count_ceo_skills(&root) >= MAX_CEO_SKILLS {
            return Ok(None);
        }
        let skill = create_own_skill(&root, input)?;
        if let Err(err) = mark_ceo_skill(&root, &skill.id, now_ms()) {
            let _ = delete_own_skill(&root, &skill.id);
            return Err(err);
        }
        drop(conn);
        self.emit(vec![Change::new(Collection::Skills, &skill.id, ChangeKind::Created)]);
        Ok(Some(get_own_skill(&root, &skill.id)?))
    }
}
