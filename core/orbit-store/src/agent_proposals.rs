//! What an agent proposes for the agents (ADR-076 pattern). A proposal asks for a new global agent. Nothing is made until the owner
//! approves it. A proposal carries a name, a role, a soul text, a tier, a department and a manager. It has no model, no browser flag, no folders and no
//! skills: an approved agent gets the defaults of `create_agent`, and the owner edits them on the Crew page.
//! At most 5 proposals wait. The name must be free when the proposal is made and again when it is approved.
use crate::{
    Change, ChangeKind, Collection, Error, Result, Store, new_id,
    agents::{Agent, AgentTier, CheckedAgent, DEFAULT_MAX_RUNS, NewAgent, insert_agent, load},
    time::now_ms,
    validate,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

pub const MAX_AGENT_PROPOSALS: usize = 5;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProposal {
    pub id: String,
    pub name: String,
    pub role: String,
    pub tier: AgentTier,
    pub department: Option<String>,
    /// Markdown text.
    pub soul: String,
    /// The id of the proposed manager.
    pub reports_to: Option<String>,
    /// The name of that manager now, so the card can say who it is.
    pub reports_to_name: Option<String>,
    pub created_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worker: Option<ProposedWorker>,
}

#[derive(Debug, Clone)]
pub struct NewAgentProposal {
    pub name: String,
    pub role: String,
    pub soul: Option<String>,
    pub reports_to: Option<String>,
    /// `manager` or `agent` (the default). A proposal is never the CEO.
    pub tier: Option<AgentTier>,
    pub department: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ProposedWorker {
    pub name: String,
    pub role: String,
    pub soul: Option<String>,
}

const SELECT: &str = "SELECT p.id, p.name, p.role, p.tier, p.department, p.body, p.reports_to, m.name, p.created_at, p.worker
    FROM agent_proposals p LEFT JOIN agents m ON m.id = p.reports_to";

fn read(r: &rusqlite::Row<'_>) -> rusqlite::Result<Result<AgentProposal>> {
    let tier: String = r.get(3)?;
    let (id, name, role, department, soul) = (r.get(0)?, r.get(1)?, r.get(2)?, r.get(4)?, r.get(5)?);
    let (reports_to, reports_to_name, created_at) = (r.get(6)?, r.get(7)?, r.get(8)?);
    let worker: Option<String> = r.get(9)?;
    Ok((|| {
        let worker = worker.as_deref().map(serde_json::from_str).transpose()
            .map_err(|_| Error::Corrupt("invalid worker in agent proposal".into()))?;
        Ok(AgentProposal { id, name, role, tier: AgentTier::parse(&tier)?, department, soul, reports_to, reports_to_name, created_at, worker })
    })())
}

fn load_proposal(conn: &Connection, id: &str) -> Result<AgentProposal> {
    conn.query_row(&format!("{SELECT} WHERE p.id = ?1"), [id], read).optional()?.ok_or(Error::NotFound { what: "proposal" })?
}

/// Refuse a name that an agent already has, or (when `proposals`) a waiting proposal. Case and outer spaces do not count.
fn check_name_free(conn: &Connection, name: &str, proposals: bool) -> Result<()> {
    let wanted = name.trim().to_lowercase();
    let mut sources = vec![("SELECT name FROM agents", "an agent")];
    if proposals {
        sources.push((
            "SELECT name FROM agent_proposals UNION ALL SELECT json_extract(worker, '$.name') FROM agent_proposals WHERE worker IS NOT NULL",
            "a waiting proposal",
        ));
    }
    for (sql, who) in sources {
        let mut stmt = conn.prepare(sql)?;
        let taken = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        if taken.iter().any(|n| n.trim().to_lowercase() == wanted) {
            return Err(Error::conflict("name_taken", format!("{who} is already named \"{}\"", name.trim())));
        }
    }
    Ok(())
}

impl Store {
    /// Every waiting proposal, oldest first.
    pub fn list_agent_proposals(&self) -> Result<Vec<AgentProposal>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(&format!("{SELECT} ORDER BY p.created_at, p.id"))?;
        stmt.query_map([], read)?.map(|r| r?).collect()
    }

    /// Record a proposal. No agent is made. The input rules are those of `create_agent`.
    pub fn propose_agent(&self, new: NewAgentProposal) -> Result<AgentProposal> {
        self.propose_agent_with_worker(new, None)
    }

    /// A manager and its first direct report share one proposal and approval.
    pub fn propose_agent_with_worker(&self, new: NewAgentProposal, worker: Option<ProposedWorker>) -> Result<AgentProposal> {
        if new.tier == Some(AgentTier::Ceo) {
            return Err(Error::invalid("tier", "a proposal cannot be the CEO"));
        }
        let checked = NewAgent { name: new.name, role: new.role, reports_to: None, soul: new.soul, tier: new.tier, department: new.department, max_runs: None }.checked()?;
        let worker = worker.map(|worker| {
            if checked.tier != AgentTier::Manager {
                return Err(Error::invalid("worker", "only a manager proposal may include a worker"));
            }
            let checked_worker = NewAgent {
                name: worker.name, role: worker.role, soul: worker.soul, reports_to: None, tier: Some(AgentTier::Agent),
                department: checked.department.clone(), max_runs: None,
            }.checked()?;
            if checked.name.to_lowercase() == checked_worker.name.to_lowercase() {
                return Err(Error::conflict("name_taken", "the manager and worker need different names"));
            }
            Ok(ProposedWorker { name: checked_worker.name, role: checked_worker.role, soul: Some(checked_worker.soul) })
        }).transpose()?;
        let worker_json = worker.as_ref().map(serde_json::to_string).transpose()
            .map_err(|_| Error::Corrupt("could not encode worker proposal".into()))?;
        if let Some(manager) = &new.reports_to {
            validate::id("reportsTo", manager)?;
        }
        let id = new_id();
        let proposal = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let waiting: i64 = tx.query_row("SELECT COUNT(*) FROM agent_proposals", [], |r| r.get(0))?;
            if usize::try_from(waiting).unwrap_or(usize::MAX) >= MAX_AGENT_PROPOSALS {
                return Err(Error::conflict("too_many_proposals", format!("{MAX_AGENT_PROPOSALS} agent proposals already wait for the owner")));
            }
            check_name_free(&tx, &checked.name, true)?;
            if let Some(worker) = &worker {
                check_name_free(&tx, &worker.name, true)?;
            }
            if let Some(manager) = &new.reports_to {
                let known: bool = tx.query_row("SELECT EXISTS (SELECT 1 FROM agents WHERE id = ?1)", [manager], |r| r.get(0))?;
                if !known {
                    return Err(Error::invalid("reportsTo", "no agent has this id"));
                }
            }
            tx.execute(
                "INSERT INTO agent_proposals (id, name, role, kit, personality, how_it_works, rules, lessons, body, tier, department, reports_to, created_at, worker)
                 VALUES (?1, ?2, ?3, 'think', '', '', '', '', ?4, ?5, ?6, ?7, ?8, ?9)",
                params![id, checked.name, checked.role, checked.soul, checked.tier.as_str(), checked.department, new.reports_to, now_ms(), worker_json],
            )?;
            tx.commit()?;
            load_proposal(&conn, &id)?
        };
        self.emit(vec![Change::new(Collection::Agents, &id, ChangeKind::Created)]);
        Ok(proposal)
    }

    /// The owner approves: the agent is made now (soul version 1, defaults for the rest), and the proposal is gone. All in one transaction.
    /// A proposal that no longer fits (the name is taken, the manager is gone) is refused and stays, so the owner can reject it.
    pub fn approve_agent_proposal(&self, id: &str) -> Result<Agent> {
        validate::id("id", id)?;
        let (agent, worker_id) = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let mut p = load_proposal(&tx, id)?;
            // ADR-185. Every agent is a worker with no manager, also from a proposal that is older than the bots.
            p.tier = AgentTier::Agent;
            p.reports_to = None;
            check_name_free(&tx, &p.name, false)?; // the proposal row holds the name too, so only agents count
            if let Some(worker) = &p.worker {
                check_name_free(&tx, &worker.name, false)?;
            }
            let agent_id = insert_agent(&tx, &CheckedAgent {
                name: p.name, role: p.role, reports_to: p.reports_to, soul: p.soul, tier: p.tier,
                department: p.department.clone(), max_runs: DEFAULT_MAX_RUNS,
            })?;
            let worker_id = p.worker.map(|worker| insert_agent(&tx, &CheckedAgent {
                name: worker.name, role: worker.role, reports_to: None, soul: worker.soul.unwrap_or_default(),
                tier: AgentTier::Agent, department: p.department, max_runs: DEFAULT_MAX_RUNS,
            })).transpose()?;
            tx.execute("DELETE FROM agent_proposals WHERE id = ?1", [id])?;
            let manager_undo = self.files_write(&tx, &agent_id, true)?;
            let worker_undo = match worker_id.as_ref().map(|id| self.files_write(&tx, id, true)).transpose() {
                Ok(undo) => undo,
                Err(err) => {
                    self.files_undo(manager_undo);
                    return Err(err);
                }
            };
            if let Err(err) = tx.commit() {
                if let Some(undo) = worker_undo {
                    self.files_undo(undo);
                }
                self.files_undo(manager_undo);
                return Err(err.into());
            }
            (load(&conn, &agent_id)?, worker_id)
        };
        let mut changes = vec![Change::new(Collection::Agents, &agent.id, ChangeKind::Created)];
        if let Some(worker_id) = worker_id {
            changes.push(Change::new(Collection::Agents, &worker_id, ChangeKind::Created));
        }
        changes.push(Change::new(Collection::Agents, id, ChangeKind::Deleted));
        self.emit(changes);
        Ok(agent)
    }

    /// The owner says no. The proposal is deleted and no agent is made.
    pub fn reject_agent_proposal(&self, id: &str) -> Result<()> {
        validate::id("id", id)?;
        if self.lock().execute("DELETE FROM agent_proposals WHERE id = ?1", [id])? == 0 {
            return Err(Error::NotFound { what: "proposal" });
        }
        self.emit(vec![Change::new(Collection::Agents, id, ChangeKind::Deleted)]);
        Ok(())
    }
}
