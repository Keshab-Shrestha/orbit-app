//! Prepare one delegated Board assignment. The task, optional teammate, and replay receipt commit together.
use crate::{
    Agent, AgentTier, Change, ChangeKind, Collection, Error, NewTask, Result, Store, Task,
    agents::{self, CheckedAgent, insert_agent},
    new_id, tasks, validate,
};
use rusqlite::{OptionalExtension, Transaction, params};
use std::path::Path;

/// Intersect the source's grants with the actual project directory. Resolve symlinks before testing
/// containment; an ancestor grant narrows to the project itself.
fn project_grants(grants: &[String], project_root: Option<&Path>) -> Vec<String> {
    let Some(root) = project_root
        .and_then(|path| path.canonicalize().ok())
        .filter(|path| path.is_dir())
    else {
        return Vec::new();
    };
    let mut scoped = Vec::new();
    for grant in grants {
        let Ok(path) = Path::new(grant).canonicalize() else {
            continue;
        };
        if !path.is_dir() {
            continue;
        }
        if root.starts_with(&path) {
            return vec![root.display().to_string()];
        }
        if path.starts_with(&root) {
            let path = path.display().to_string();
            if !scoped.contains(&path) {
                scoped.push(path);
            }
        }
    }
    scoped
}

fn copy_specialist(tx: &Transaction<'_>, source: &Agent, root: Option<&Path>) -> Result<String> {
    let names = agents::list_all(tx)?
        .into_iter()
        .map(|a| a.name.to_lowercase())
        .collect::<std::collections::HashSet<_>>();
    let mut n = 2;
    let name = loop {
        let suffix = format!(" {n}");
        let prefix: String = source.name.chars().take(validate::NAME_MAX - suffix.len()).collect();
        let name = format!("{prefix}{suffix}");
        if !names.contains(&name.to_lowercase()) {
            break name;
        }
        n += 1;
    };
    let id = insert_agent(
        tx,
        &CheckedAgent {
            name,
            role: source.role.clone(),
            soul: source.soul.clone(),
            reports_to: source.reports_to.clone(),
            tier: if source.tier == AgentTier::Ceo {
                AgentTier::Agent
            } else {
                source.tier
            },
            department: source.department.clone(),
            max_runs: source.max_runs,
        },
    )?;
    tx.execute(
        "UPDATE agents SET model=?2, browser=?3, folder_grants=?4, skill_ids=?5 WHERE id=?1",
        params![
            id,
            source.model,
            source.browser,
            serde_json::json!(project_grants(&source.folder_grants, root)).to_string(),
            serde_json::json!(source.skill_ids).to_string()
        ],
    )?;
    // Inherit provenance, so both agents can subsequently change independently.
    tx.execute(
        "INSERT INTO agent_shared_matches(agent_id,skill_id,dismissed)
         SELECT ?1,skill_id,dismissed FROM agent_shared_matches WHERE agent_id=?2",
        params![id, source.id],
    )?;
    Ok(id)
}

impl Store {
    pub fn prepare_agent_assignment(
        &self,
        key: &str,
        source_id: &str,
        busy: bool,
        project_root: Option<&Path>,
        input: NewTask,
    ) -> Result<(Task, Agent)> {
        self.assign_specialist(key, source_id, busy, None, project_root, input)
    }

    pub fn assign_available_specialist(
        &self, key: &str, source_id: &str, active: &[String], project_root: Option<&Path>, input: NewTask,
    ) -> Result<(Task, Agent)> {
        self.assign_specialist(key, source_id, active.iter().any(|id| id == source_id), Some(active), project_root, input)
    }

    fn assign_specialist(
        &self, key: &str, source_id: &str, busy: bool, active: Option<&[String]>,
        project_root: Option<&Path>, mut input: NewTask,
    ) -> Result<(Task, Agent)> {
        let key = validate::line("assignmentKey", key, 512)?;
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let previous: Option<(String, String, Option<String>)> = tx.query_row(
            "SELECT source_agent_id, assigned_agent_id, task_id FROM agent_assignment_receipts WHERE assignment_key=?1", [&key],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        ).optional()?;
        if let Some((expected, assigned, task_id)) = previous {
            if expected != source_id {
                return Err(Error::conflict(
                    "assignment_changed",
                    "This assignment was prepared for another specialist",
                ));
            }
            let task = tasks::load(&tx, &task_id.ok_or(Error::NotFound { what: "assigned task" })?)?;
            if task.agent_id.as_ref() != Some(&assigned) {
                return Err(Error::conflict(
                    "assignment_changed",
                    "The Board assignment has changed",
                ));
            }
            let agent = agents::load(&tx, &assigned)?;
            return Ok((task, agent));
        }
        let source = agents::load(&tx, source_id)?;
        if source.status == agents::AgentStatus::Paused {
            return Err(Error::conflict("agent_paused", "This specialist is paused. Resume it or choose a replacement."));
        }
        let mut reused = None;
        if busy && source.tier == AgentTier::Agent && let Some(active) = active {
            let grants = project_grants(&source.folder_grants, project_root);
            for peer in agents::list_all(&tx)? {
                if peer.id == source.id || active.contains(&peer.id) || peer.status != agents::AgentStatus::Idle
                    || peer.tier != source.tier || peer.role != source.role || peer.soul != source.soul
                    || peer.reports_to != source.reports_to || peer.department != source.department
                    || peer.model != source.model || peer.browser != source.browser || peer.max_runs != source.max_runs
                    || peer.folder_grants != grants || peer.skill_ids != source.skill_ids {
                    continue;
                }
                let eligible: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM agent_assignment_receipts WHERE source_agent_id=?1 AND assigned_agent_id=?2)
                     AND NOT EXISTS(SELECT 1 FROM tasks WHERE agent_id=?2 AND state NOT IN ('done','failed'))
                     AND NOT EXISTS(SELECT 1 FROM agents WHERE reports_to=?2)",
                    params![source_id, peer.id], |row| row.get(0),
                )?;
                if eligible {
                    reused = Some(peer.id);
                    break;
                }
            }
        }
        let created = busy && reused.is_none();
        let agent_id = if let Some(id) = reused {
            id
        } else if busy {
            copy_specialist(&tx, &source, project_root)?
        } else {
            source.id
        };
        input.agent_id = Some(agent_id.clone());
        let task_id = new_id();
        tasks::insert_task(&tx, &task_id, input)?;
        tx.execute(
            "INSERT INTO agent_assignment_receipts (assignment_key, source_agent_id, assigned_agent_id, task_id) VALUES (?1, ?2, ?3, ?4)",
            params![key, source_id, agent_id, task_id],
        )?;
        let task = tasks::load(&tx, &task_id)?;
        let agent = agents::load(&tx, &agent_id)?;
        let undo = if created {
            Some(self.files_write(&tx, &agent_id, true)?)
        } else {
            None
        };
        if let Err(err) = tx.commit() {
            if let Some(undo) = undo {
                self.files_undo(undo);
            }
            return Err(err.into());
        }
        drop(conn);
        let mut changes = vec![Change::new(Collection::Tasks, &task_id, ChangeKind::Created)];
        if created {
            changes.push(Change::new(Collection::Agents, &agent_id, ChangeKind::Created));
            if !agent.skill_ids.is_empty() {
                changes.push(Change {
                    collection: Collection::Skills,
                    id: None,
                    kind: ChangeKind::Updated,
                });
            }
        }
        self.emit(changes);
        Ok((task, agent))
    }
}
