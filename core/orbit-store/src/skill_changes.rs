//! Improver lifecycle decisions overlay Orbit's own skill files. Assignment IDs stay in place, so
//! restoring a skill also restores its original behaviour without rewriting any agent or workflow.
use crate::{
    Change, ChangeKind, Collection, Error, OwnSkill, Result, Store,
    get_own_skill, list_own_skills, new_id, time::now_ms, validate,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

/// Instructions for a task. A shared file has no Orbit ownership or edit permissions.
#[derive(Debug)]
pub struct RunSkill {
    pub id: String,
    pub name: String,
    pub body: String,
}

const COLS: &str = "id, source_id, source_name, target_id, target_name, reason, state";
pub(crate) const CONTEXT_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillChangeDraft {
    pub source_id: String,
    pub target_id: Option<String>,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillChange {
    pub id: String,
    pub source_id: String,
    pub source_name: String,
    pub target_id: Option<String>,
    pub target_name: Option<String>,
    pub reason: String,
    pub state: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImpactAgent {
    pub id: String,
    pub name: String,
    pub change: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImpactAutomation {
    pub id: String,
    pub name: String,
    pub kind: &'static str,
    pub enabled: bool,
    pub steps: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillChangeReview {
    pub agents: Vec<ImpactAgent>,
    pub automations: Vec<ImpactAutomation>,
    pub review_token: String,
    pub merged_body: Option<String>,
    pub source_body: String,
    #[serde(skip)]
    source_raw: String,
    #[serde(skip)]
    source_name: String,
}

pub(crate) type Active = BTreeMap<String, (Option<String>, String, String)>;

fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<SkillChange> {
    Ok(SkillChange {
        id: r.get(0)?, source_id: r.get(1)?, source_name: r.get(2)?, target_id: r.get(3)?,
        target_name: r.get(4)?, reason: r.get(5)?, state: r.get(6)?,
    })
}

fn get(conn: &Connection, id: &str) -> Result<SkillChange> {
    validate::id("id", id)?;
    conn.query_row(&format!("SELECT {COLS} FROM skill_changes WHERE id = ?1"), [id], row)
        .optional()?.ok_or(Error::NotFound { what: "skill proposal" })
}

pub(crate) fn active(conn: &Connection) -> Result<Active> {
    let mut stmt = conn.prepare("SELECT source_id, target_id, source_name, source_body FROM skill_changes WHERE state = 'applied' ORDER BY source_id")?;
    Ok(stmt.query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?, r.get(3)?))))?.collect::<rusqlite::Result<_>>()?)
}

pub(crate) fn destination<'a>(id: &'a str, changes: &'a Active) -> Option<&'a str> {
    let mut dest = id;
    for _ in 0..=changes.len() {
        match changes.get(dest) {
            None => return Some(dest),
            Some((next, _, _)) => dest = next.as_deref()?,
        }
    }
    None
}

pub(crate) fn effective_body(skill: &OwnSkill, changes: &Active) -> String {
    let mut result = skill.body.clone();
    let mut seen = HashSet::from([skill.body.trim()]);
    for (id, (_, name, body)) in changes {
        if destination(id, changes) == Some(skill.id.as_str()) && !body.trim().is_empty() && seen.insert(body.trim()) {
            result.push_str(&format!("\n\n## Merged from {name}\n\n{body}"));
        }
    }
    result
}

fn personal(root: &std::path::Path, id: &str) -> Result<OwnSkill> {
    let skill = get_own_skill(root, id)?;
    if skill.hub {
        return Err(Error::invalid("skillId", "community skills use their existing install and uninstall flow"));
    }
    Ok(skill)
}

fn insert(conn: &Connection, source: &OwnSkill, target: Option<&OwnSkill>, reason: &str) -> Result<SkillChange> {
    let pending: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM skill_changes WHERE source_id = ?1 AND state IN ('proposed', 'applied'))",
        [&source.id], |r| r.get(0),
    )?;
    if pending {
        return Err(Error::conflict("skill_change_exists", "This skill already has an active or pending change."));
    }
    let id = new_id();
    conn.execute(
        "INSERT INTO skill_changes (id, source_id, source_name, target_id, target_name, reason, state, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'proposed', ?7)",
        params![id, source.id, source.name, target.map(|s| &s.id), target.map(|s| &s.name), reason, now_ms()],
    )?;
    get(conn, &id)
}

fn review(conn: &Connection, root: &std::path::Path, proposal: &SkillChange) -> Result<SkillChangeReview> {
    if proposal.state != "proposed" {
        return Err(Error::conflict("not_proposed", "This skill change is no longer pending."));
    }
    let source = personal(root, &proposal.source_id)?;
    let target = proposal.target_id.as_deref().map(|id| personal(root, id)).transpose()?;
    let changes = active(conn)?;
    if changes.contains_key(&source.id) || target.as_ref().is_some_and(|s| s.id == source.id || changes.contains_key(&s.id)) {
        return Err(Error::conflict("skill_changed", "The source or destination is no longer active."));
    }
    let source_body = effective_body(&source, &changes);
    let merged_body = if let Some(target) = &target {
        let mut next = changes.clone();
        next.insert(source.id.clone(), (Some(target.id.clone()), source.name.clone(), source.body.clone()));
        let body = effective_body(target, &next);
        if body.len() + target.name.len() + 32 > CONTEXT_BYTES {
            return Err(Error::conflict("skill_merge_too_large", "The merged instructions exceed Orbit's skill context limit."));
        }
        Some(body)
    } else {
        None
    };
    let target_text_changed = target.as_ref().zip(merged_body.as_ref())
        .is_some_and(|(target, merged)| effective_body(target, &changes) != *merged);
    let assigned = crate::agents::list_all(conn)?;
    let agents: Vec<_> = assigned.iter().filter_map(|agent| {
        let uses = |id| agent.skill_ids.iter().any(|skill| destination(skill, &changes) == Some(id));
        let from = uses(&source.id);
        let into = target.as_ref().is_some_and(|s| uses(&s.id));
        let change = match (from, into, target.is_some()) {
            (true, true, _) => "Uses the combined skill once",
            (true, false, true) => "Uses the destination skill",
            (true, false, false) => "Stops receiving these instructions",
            (false, true, _) if target_text_changed => "Receives the merged instructions",
            _ => return None,
        };
        Some(ImpactAgent { id: agent.id.clone(), name: agent.name.clone(), change })
    }).collect();
    let ids: HashSet<_> = agents.iter().map(|agent| agent.id.as_str()).collect();
    let mut automations = Vec::new();
    for workflow in crate::workflows::load_all(conn, None)? {
        let steps: Vec<_> = workflow.steps.into_iter().enumerate()
            .filter(|(_, step)| ids.contains(step.agent_id.as_str()))
            .map(|(index, step)| format!("Step {} · {}", index + 1, assigned.iter().find(|agent| agent.id == step.agent_id).map_or("", |agent| &agent.name)))
            .collect();
        if !steps.is_empty() {
            automations.push(ImpactAutomation { id: workflow.id, name: workflow.name, kind: "Workflow", enabled: workflow.enabled, steps });
        }
    }
    for routine in crate::routines::list_all(conn)? {
        if routine.agent_id.as_deref().is_some_and(|id| ids.contains(id)) {
            automations.push(ImpactAutomation { id: routine.id, name: routine.name, kind: "Routine", enabled: !routine.paused, steps: vec![] });
        }
    }
    let snapshot = serde_json::to_vec(&(&source.name, &source.body, &source_body, target.as_ref().map(|s| (&s.name, &s.body)), &merged_body, &agents, &automations))
        .map_err(|_| Error::Corrupt("skill review snapshot".into()))?;
    let review_token = crate::hub_files::fnv_hex(&String::from_utf8_lossy(&snapshot));
    Ok(SkillChangeReview { agents, automations, review_token, merged_body, source_body, source_raw: source.body, source_name: source.name })
}

impl Store {
    pub fn list_skill_changes(&self) -> Result<Vec<SkillChange>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(&format!("SELECT {COLS} FROM skill_changes WHERE state = 'proposed' ORDER BY created_at DESC, rowid DESC"))?;
        Ok(stmt.query_map([], row)?.collect::<rusqlite::Result<_>>()?)
    }

    pub fn skill_lifecycle_status(&self, skills: &[OwnSkill]) -> Result<(HashSet<String>, BTreeMap<String, String>)> {
        let changes = active(&self.lock())?;
        let merged = skills.iter().filter(|skill| !changes.contains_key(&skill.id)).filter_map(|skill| {
            let effective = effective_body(skill, &changes);
            (effective != skill.body).then(|| (skill.id.clone(), effective))
        }).collect();
        Ok((changes.into_keys().collect(), merged))
    }

    /// Keep the lifecycle row ID in the preview. A later merge of the same
    /// two files is a different decision and cannot be undone by an old click.
    pub fn applied_skill_merges(&self) -> Result<BTreeMap<String, SkillChange>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(&format!("SELECT {COLS} FROM skill_changes WHERE state = 'applied' AND target_id IS NOT NULL"))?;
        Ok(stmt.query_map([], row)?.map(|item| item.map(|m| (m.source_id.clone(), m))).collect::<rusqlite::Result<_>>()?)
    }

    pub fn undo_skill_merge(&self, source: &str, change_id: &str) -> Result<()> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let item = get(&tx, change_id)?;
        if item.source_id != source || item.target_id.is_none() || item.state != "applied" {
            return Err(Error::conflict("impact_changed", "This merge has changed. Refresh your skills."));
        }
        let file = personal(&self.skills_root(), source)?;
        let mut changes = active(&tx)?;
        changes.remove(source);
        if effective_body(&file, &changes).len() + file.name.len() + 32 > CONTEXT_BYTES {
            return Err(Error::conflict("skill_merge_too_large", "The restored instructions exceed the skill context limit."));
        }
        // Remove this edge only. Downstream edits and earlier contributions
        // to the source survive, including in a chain of several merges.
        tx.execute("UPDATE skill_changes SET state='restored', source_body=NULL WHERE id=?1 AND state='applied'", [change_id])?;
        tx.commit()?;
        drop(conn);
        self.skill_changed(&item, true);
        Ok(())
    }

    pub fn archived_skill_ids(&self) -> Result<HashSet<String>> {
        Ok(active(&self.lock())?.into_keys().collect())
    }

    pub fn propose_skill_change(&self, input: SkillChangeDraft) -> Result<SkillChange> {
        let reason = validate::body("reason", &input.reason, 1000)?;
        let root = self.skills_root();
        let source = personal(&root, &input.source_id)?;
        let target = input.target_id.as_deref().map(|id| personal(&root, id)).transpose()?;
        let conn = self.lock();
        let changes = active(&conn)?;
        if target.as_ref().is_some_and(|s| s.id == source.id || changes.contains_key(&s.id)) {
            return Err(Error::invalid("targetId", "choose a different active Orbit skill"));
        }
        let item = insert(&conn, &source, target.as_ref(), &reason)?;
        drop(conn);
        self.skill_changed(&item, false);
        Ok(item)
    }

    /// Recommend exact duplicates and skills with no assigned agent. Historical use alone is never evidence for archive.
    pub fn suggest_skill_changes(&self) -> Result<usize> {
        let root = self.skills_root();
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let changes = active(&tx)?;
        let mut skills: Vec<_> = list_own_skills(&root).into_iter().filter(|s| !s.hub && !changes.contains_key(&s.id)).collect();
        let considered: HashSet<String> = {
            let mut stmt = tx.prepare("SELECT DISTINCT source_id FROM skill_changes")?;
            stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?
        };
        let used: HashSet<String> = crate::agents::list_all(&tx)?.iter().flat_map(|a| a.skill_ids.iter())
            .filter_map(|id| destination(id, &changes).map(str::to_owned)).collect();
        skills.sort_by_key(|s| !used.contains(&s.id));
        let mut first = BTreeMap::<&str, &OwnSkill>::new();
        let mut count = 0;
        for skill in &skills {
            let body = skill.body.trim();
            if !body.is_empty() {
                if let Some(target) = first.get(body) {
                    if !considered.contains(&skill.id) {
                        insert(&tx, skill, Some(target), "These skills contain the same instructions.")?;
                        count += 1;
                    }
                    continue;
                }
                first.insert(body, skill);
            }
            if !considered.contains(&skill.id) && !used.contains(&skill.id) &&
                !skills.iter().any(|other| other.id != skill.id && !body.is_empty() && other.body.trim() == body)
            {
                insert(&tx, skill, None, "No current agent assignment points to this skill. Review whether it is still needed.")?;
                count += 1;
            }
        }
        tx.commit()?;
        drop(conn);
        if count > 0 { self.emit(vec![Change { collection: Collection::Improvements, id: None, kind: ChangeKind::Created }]); }
        Ok(count)
    }

    pub fn review_skill_change(&self, id: &str) -> Result<SkillChangeReview> {
        let conn = self.lock();
        review(&conn, &self.skills_root(), &get(&conn, id)?)
    }

    pub fn approve_skill_change(&self, id: &str, token: &str) -> Result<SkillChange> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let mut item = get(&tx, id)?;
        let root = self.skills_root();
        let current = review(&tx, &root, &item)?;
        if current.review_token != token {
            return Err(Error::conflict("impact_changed", "The skills or affected assignments changed. Review the proposal again."));
        }
        tx.execute("UPDATE skill_changes SET state = 'applied', source_body = ?2, source_name = ?3 WHERE id = ?1",
            params![id, current.source_raw, current.source_name])?;
        tx.commit()?;
        item.state = "applied".into();
        drop(conn);
        self.skill_changed(&item, true);
        Ok(item)
    }

    pub fn reject_skill_change(&self, id: &str) -> Result<()> {
        let conn = self.lock();
        let item = get(&conn, id)?;
        if conn.execute("UPDATE skill_changes SET state = 'rejected' WHERE id = ?1 AND state = 'proposed'", [id])? == 0 {
            return Err(Error::conflict("not_proposed", "This skill change is no longer pending."));
        }
        drop(conn);
        self.skill_changed(&item, false);
        Ok(())
    }

    pub fn restore_archived_skill(&self, id: &str) -> Result<()> {
        let conn = self.lock();
        personal(&self.skills_root(), id)?;
        if conn.execute("UPDATE skill_changes SET state = 'restored', source_body = NULL WHERE source_id = ?1 AND state = 'applied'", [id])? == 0 {
            return Err(Error::conflict("not_archived", "This skill is already active."));
        }
        drop(conn);
        self.emit(vec![Change::new(Collection::Skills, id, ChangeKind::Updated)]);
        Ok(())
    }

    /// Assigned skill IDs resolve to their active destinations and merged instructions at run start.
    pub fn resolve_run_skills(&self, agent: &str) -> Result<(Vec<RunSkill>, usize)> {
        self.resolve_run_skills_with_home(agent, None)
    }

    pub fn resolve_run_skills_with_home(&self, agent: &str, home: Option<&std::path::Path>) -> Result<(Vec<RunSkill>, usize)> {
        let (skills, omitted, _) = self.resolve_task_skills(agent, home, None)?;
        Ok((skills, omitted))
    }

    pub fn resolve_task_skills(&self, agent: &str, home: Option<&std::path::Path>, task: Option<&str>) -> Result<(Vec<RunSkill>, usize, usize)> {
        let focus = task.filter(|t| !t.trim().is_empty()).map(crate::shared_matches::TaskFocus::new);
        let conn = self.lock();
        let agent = crate::agents::load(&conn, agent)?;
        let changes = active(&conn)?;
        drop(conn);
        // Match the same bounded, link-free catalog as the Library. Never join an assignment to a path.
        let mut shared = BTreeMap::new();
        if agent.skill_ids.iter().any(|id| id.starts_with("user:"))
            && let Some(root) = home.and_then(crate::user_skill_root)
        {
            for skill in crate::scan_skills(&[root]).skills {
                shared.insert(skill.id.clone(), skill);
            }
        }
        let mut visited = HashSet::new();
        let mut candidates = Vec::new();
        let mut omitted = 0;
        let mut inactive = 0;
        for id in &agent.skill_ids {
            let (skill, description) = if id.starts_with("user:") {
                if !visited.insert(id.as_str()) { continue; }
                let Some(skill) = shared.remove(id) else { omitted += 1; continue };
                let body = crate::skill_files::strip_front_matter(&skill.body).to_owned();
                (RunSkill { id: skill.id, name: skill.name, body }, skill.description)
            } else if id.starts_with(crate::OWN_SKILL_PREFIX) {
                let Some(dest) = destination(id, &changes) else { continue };
                if !visited.insert(dest) { continue; }
                let Ok(skill) = get_own_skill(&self.skills_root(), dest) else { omitted += 1; continue };
                let body = effective_body(&skill, &changes);
                (RunSkill { id: skill.id, name: skill.name, body }, skill.description)
            } else { continue };
            if skill.body.trim().is_empty() { omitted += 1; continue; }
            let score = focus.as_ref().map_or(1, |f| f.score(&skill.id, &skill.name, &description));
            if score == 0 { inactive += 1; continue; }
            candidates.push((score, skill));
        }
        candidates.sort_by_key(|(score, _)| std::cmp::Reverse(*score));
        let mut skills = Vec::new();
        let mut bytes = 0;
        let mut seen = crate::shared_matches::Seen::default();
        for (_, skill) in candidates {
            let size = skill.body.len() + skill.name.len() + 32;
            if bytes + size > CONTEXT_BYTES { omitted += 1; continue; }
            if focus.is_some() && !seen.add(&skill.id, &skill.name, &skill.body) { inactive += 1; continue; }
            bytes += size;
            skills.push(skill);
        }
        Ok((skills, omitted, inactive))
    }

    pub fn edit_managed_skill(&self, id: &str, patch: crate::OwnSkillPatch) -> Result<OwnSkill> {
        let conn = self.lock();
        if active(&conn)?.contains_key(id) {
            return Err(Error::conflict("skill_archived", "Restore this skill before editing it."));
        }
        let skill = crate::update_own_skill(&self.skills_root(), id, patch)?;
        drop(conn);
        self.emit(vec![Change::new(Collection::Skills, id, ChangeKind::Updated)]);
        Ok(skill)
    }

    pub fn skill_versions(&self, id: &str) -> Result<Vec<crate::SkillVersion>> {
        let _guard = self.lock();
        crate::skill_files::history::list(&self.skills_root(), id)
    }

    pub fn compare_skill_version(&self, id: &str, version: &str) -> Result<crate::SkillVersionComparison> {
        let _guard = self.lock();
        crate::skill_files::history::compare(&self.skills_root(), id, version)
    }

    pub fn restore_skill_version(&self, id: &str, version: &str, current_token: &str) -> Result<OwnSkill> {
        let conn = self.lock();
        let changes = active(&conn)?;
        if changes.contains_key(id) {
            return Err(Error::conflict("skill_archived", "Reactivate this skill before restoring an earlier version."));
        }
        let root = self.skills_root();
        let mut skill = get_own_skill(&root, id)?;
        let restored = crate::skill_files::history::restore(&root, id, version, current_token, |version| {
            if changes.keys().any(|source| destination(source, &changes) == Some(id)) {
                skill.name.clone_from(&version.name);
                skill.body.clone_from(&version.body);
                if effective_body(&skill, &changes).len() + skill.name.len() + 32 > CONTEXT_BYTES {
                    return Err(Error::conflict("skill_merge_too_large", "This version and its merged instructions exceed Orbit's skill context limit."));
                }
            }
            Ok(())
        })?;
        drop(conn);
        self.emit(vec![Change::new(Collection::Skills, id, ChangeKind::Updated)]);
        Ok(restored)
    }

    pub fn delete_managed_skill(&self, id: &str) -> Result<()> {
        let conn = self.lock();
        if active(&conn)?.iter().any(|(source, (target, _, _))| source == id || target.as_deref() == Some(id)) {
            return Err(Error::conflict("skill_in_lifecycle", "Restore the archived skill or its merged sources before removing it."));
        }
        crate::delete_own_skill(&self.skills_root(), id)?;
        drop(conn);
        self.emit(vec![Change::new(Collection::Skills, id, ChangeKind::Deleted)]);
        Ok(())
    }

    fn skill_changed(&self, item: &SkillChange, applied: bool) {
        let mut notices = vec![Change::new(Collection::Improvements, &item.id, ChangeKind::Updated)];
        if applied { notices.push(Change::new(Collection::Skills, &item.source_id, ChangeKind::Updated)); }
        self.emit(notices);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{AgentPatch, NewAgent, NewOwnSkill, NewRoutine, NewWorkflow, Step, Trigger, create_own_skill};
    use std::sync::Arc;

    fn fixture() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
        (dir, store)
    }

    fn skill(store: &Store, name: &str, body: &str) -> OwnSkill {
        create_own_skill(&store.skills_root(), NewOwnSkill {
            name: name.into(), description: "A fixture skill".into(), body: body.into(), source_ref: None,
        }).unwrap()
    }

    fn agent(store: &Store, name: &str, ids: &[&str]) -> String {
        let created = store.create_agent(serde_json::from_value::<NewAgent>(serde_json::json!({
            "name": name, "role": "Reviewer",
        })).unwrap()).unwrap();
        store.update_agent(&created.id, AgentPatch {
            skill_ids: Some(ids.iter().map(|id| (*id).to_owned()).collect()), ..Default::default()
        }).unwrap();
        created.id
    }

    #[test]
    fn shared_skills_use_exact_assignments_and_reload_at_run_start() {
        let (dir, store) = fixture();
        let own = skill(&store, "Checklist", "Private");
        let root = dir.path().join(".claude/skills");
        let path = root.join("review/SKILL.md");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "---\nname: Checklist\ndescription: Example\n---\nShared").unwrap();
        std::os::unix::fs::symlink(root.join("review"), root.join("linked")).unwrap();
        let worker = agent(&store, "Reviewer", &["user:review", &own.id, "user:missing", "user:linked", "project:p:review"]);
        let resolve = || store.resolve_run_skills_with_home(&worker, Some(dir.path())).unwrap();
        let (skills, omitted) = resolve();
        assert_eq!((skills.len(), omitted), (2, 2));
        assert_eq!(skills[0].name, skills[1].name);
        assert_eq!(skills[0].body, "Shared");
        assert_eq!(skills[1].body, "Private");
        std::fs::write(&path, "Revised").unwrap();
        assert_eq!(resolve().0[0].body, "Revised");
        std::fs::write(&path, "a".repeat(CONTEXT_BYTES)).unwrap();
        assert_eq!(resolve().1, 3);
        std::fs::remove_file(&path).unwrap();
        assert_eq!(resolve().0[0].id, own.id);
        assert_eq!(resolve().1, 3);
    }

    #[test]
    fn skill_version_restore_preserves_assignments_and_the_superseded_version() {
        let (dir, store) = fixture();
        let original = skill(&store, "Release checklist", "First instructions");
        let worker = agent(&store, "Writer", &[&original.id]);
        let workflow = store.create_workflow(NewWorkflow {
            name: "Publish".into(), trigger: Trigger::Manual {}, project_id: None, layout: None,
            steps: Some(vec![Step { id: "write".into(), agent_id: worker.clone(), prompt: "Write.".into(), depends_on: None }]),
        }).unwrap();
        let routine = store.create_routine(NewRoutine {
            name: "Release reminder".into(), schedule: "daily at 9:00 AM".into(), agent_id: Some(worker.clone()), prompt: "Review.".into(),
        }).unwrap();
        assert!(store.skill_versions(&original.id).unwrap().is_empty());
        store.edit_managed_skill(&original.id, crate::OwnSkillPatch {
            name: Some("Release checklist revised".into()), body: Some("Second instructions".into()), ..Default::default()
        }).unwrap();
        let stale = store.compare_skill_version(&original.id, "1").unwrap();
        store.edit_managed_skill(&original.id, crate::OwnSkillPatch { description: Some("Published notes".into()), ..Default::default() }).unwrap();
        store.edit_managed_skill(&original.id, crate::OwnSkillPatch::default()).unwrap();
        assert!(matches!(store.restore_skill_version(&original.id, "1", &stale.current_token),
            Err(Error::Conflict { code: "skill_version_changed", .. })));
        drop(store);

        let store = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
        assert_eq!(store.skill_versions(&original.id).unwrap().iter().map(|v| v.id.as_str()).collect::<Vec<_>>(), ["2", "1"]);
        let comparison = store.compare_skill_version(&original.id, "1").unwrap();
        let restored = store.restore_skill_version(&original.id, "1", &comparison.current_token).unwrap();
        assert_eq!((restored.id, restored.name, restored.description, restored.body),
            (original.id.clone(), original.name, original.description, original.body.clone()));
        assert_eq!(store.get_agent(&worker).unwrap().skill_ids, std::slice::from_ref(&original.id));
        assert_eq!(store.get_workflow(&workflow.id).unwrap().steps[0].agent_id, worker);
        assert_eq!(store.get_routine(&routine.id).unwrap().agent_id.as_deref(), Some(worker.as_str()));
        assert_eq!(store.resolve_run_skills(&worker).unwrap().0[0].body, original.body);
        let after = store.compare_skill_version(&original.id, "3").unwrap();
        assert_eq!((after.previous.description.as_str(), after.previous.body.as_str()), ("Published notes", "Second instructions"));
    }

    #[test]
    fn archive_approval_checks_live_impact_and_restore_resumes_assignments() {
        let (_dir, store) = fixture();
        let source = skill(&store, "Release notes", "Read the release notes.");
        let assigned = agent(&store, "Writer", &[&source.id]);
        let workflow = store.create_workflow(NewWorkflow {
            name: "Publish".into(), trigger: Trigger::Manual {}, project_id: None, layout: None,
            steps: Some(vec![Step { id: "write".into(), agent_id: assigned.clone(), prompt: "Write.".into(), depends_on: None }]),
        }).unwrap();
        let proposal = store.propose_skill_change(SkillChangeDraft {
            source_id: source.id.clone(), target_id: None, reason: "Consolidate our release process.".into(),
        }).unwrap();
        let before = store.review_skill_change(&proposal.id).unwrap();
        assert_eq!(before.agents[0].name, "Writer");
        assert_eq!(before.automations[0].id, workflow.id);
        store.create_routine(NewRoutine {
            name: "Release reminder".into(), schedule: "daily at 9:00 AM".into(), agent_id: Some(assigned.clone()), prompt: "Review.".into(),
        }).unwrap();
        assert!(matches!(store.approve_skill_change(&proposal.id, &before.review_token),
            Err(Error::Conflict { code: "impact_changed", .. })));
        let updated = store.review_skill_change(&proposal.id).unwrap();
        assert_eq!(updated.automations.len(), 2);
        assert_eq!(store.resolve_run_skills(&assigned).unwrap().0[0].id, source.id);
        store.approve_skill_change(&proposal.id, &updated.review_token).unwrap();
        assert!(store.resolve_run_skills(&assigned).unwrap().0.is_empty());
        assert_eq!(store.get_agent(&assigned).unwrap().skill_ids, vec![source.id.clone()]);
        store.restore_archived_skill(&source.id).unwrap();
        assert_eq!(store.resolve_run_skills(&assigned).unwrap().0[0].body, source.body);
    }

    #[test]
    fn merge_consolidates_both_assignments_and_restore_removes_the_contribution() {
        let (_dir, store) = fixture();
        let source = skill(&store, "Smoke note", "Review the smoke results.");
        let target = skill(&store, "Review run", "Check the diff.");
        let both = agent(&store, "Maintainer", &[&source.id, &target.id]);
        let target_only = agent(&store, "Auditor", &[&target.id]);
        let proposal = store.propose_skill_change(SkillChangeDraft {
            source_id: source.id.clone(), target_id: Some(target.id.clone()), reason: "Keep one review procedure.".into(),
        }).unwrap();
        let impact = store.review_skill_change(&proposal.id).unwrap();
        assert_eq!(impact.agents.len(), 2);
        assert!(impact.agents.iter().any(|a| a.id == target_only));
        let combined = impact.merged_body.unwrap();
        assert!(combined.contains(&source.body) && combined.contains(&target.body));
        store.approve_skill_change(&proposal.id, &impact.review_token).unwrap();
        let runtime = store.resolve_run_skills(&both).unwrap().0;
        assert_eq!(runtime.len(), 1);
        assert_eq!((runtime[0].id.as_str(), runtime[0].body.as_str()), (target.id.as_str(), combined.as_str()));
        assert_eq!(get_own_skill(&store.skills_root(), &target.id).unwrap().body, target.body);
        let applied = store.applied_skill_merges().unwrap();
        assert_eq!(applied[&source.id].id, proposal.id);
        assert!(store.undo_skill_merge(&target.id, &proposal.id).is_err());
        store.undo_skill_merge(&source.id, &proposal.id).unwrap();
        assert!(store.applied_skill_merges().unwrap().is_empty());
        assert!(store.undo_skill_merge(&source.id, &proposal.id).is_err());
        assert_eq!(store.resolve_run_skills(&both).unwrap().0.len(), 2);
        assert_eq!(store.resolve_run_skills(&target_only).unwrap().0[0].body, target.body);
    }

    #[test]
    fn undo_middle_merge_preserves_earlier_sources_and_rejects_stale_undo() {
        let (_dir, store) = fixture();
        let a = skill(&store, "Alpha", "Instruction A");
        let b = skill(&store, "Beta", "Instruction B");
        let c = skill(&store, "Gamma", "Instruction C");
        let owner = agent(&store, "Operator", &[&a.id]);
        let merge = |src: &OwnSkill, dst: &OwnSkill| {
            let change = store.propose_skill_change(SkillChangeDraft {
                source_id: src.id.clone(), target_id: Some(dst.id.clone()), reason: "Combine checks".into()
            }).unwrap();
            let token = store.review_skill_change(&change.id).unwrap().review_token;
            store.approve_skill_change(&change.id, &token).unwrap();
            change.id
        };
        merge(&a, &b);
        let old = merge(&b, &c);
        store.undo_skill_merge(&b.id, &old).unwrap();
        let resolved = store.resolve_run_skills(&owner).unwrap().0;
        assert_eq!(resolved[0].id, b.id);
        assert!(resolved[0].body.contains(&a.body));
        let current = merge(&b, &c);
        assert!(store.undo_skill_merge(&b.id, &old).is_err());
        assert_eq!(store.applied_skill_merges().unwrap()[&b.id].id, current);
        assert_eq!(store.resolve_run_skills(&owner).unwrap().0[0].id, c.id);
    }

    #[test]
    fn suggestions_are_reviewable_and_repeated_scans_are_idempotent() {
        let (_dir, store) = fixture();
        let a = skill(&store, "Active", "Same instructions");
        let b = skill(&store, "Copy", "Same instructions");
        let c = skill(&store, "Unassigned", "Other instructions");
        agent(&store, "Maintainer", &[&a.id]);
        assert_eq!(store.suggest_skill_changes().unwrap(), 2);
        let rows = store.list_skill_changes().unwrap();
        assert!(rows.iter().any(|r| r.source_id == b.id && r.target_id.as_ref() == Some(&a.id)));
        assert!(rows.iter().any(|r| r.source_id == c.id && r.target_id.is_none()));
        store.reject_skill_change(&rows[0].id).unwrap();
        assert_eq!(store.suggest_skill_changes().unwrap(), 0);
        assert!(store.archived_skill_ids().unwrap().is_empty());
    }
}
