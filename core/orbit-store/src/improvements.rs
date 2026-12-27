//! Improver proposals keep the old and new text until the owner approves or rejects.
use crate::{
    Change, ChangeKind, Collection, Error, Result, Store, SuggestionSource, new_id,
    skill_files::{OWN_SKILL_PREFIX, OwnSkillPatch, get_own_skill, list_own_skills},
    time::now_ms,
    validate::{self, SOUL_MAX},
};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// The most rows the table keeps. The oldest settled rows go first.
pub const IMPROVEMENTS_MAX: usize = 500;
const LIST_MAX: usize = 100;
const SKILL_MAX_BYTES: usize = 64 * 1024;
const WHY_MAX: usize = 1000;
const EVIDENCE_MAX: usize = 10;
const EVIDENCE_CHARS: usize = 200;
const DAY_MS: i64 = 86_400_000;
const REVIEW_DAYS_MS: i64 = 30 * DAY_MS;
const LOW_MAX: i64 = 5;
const LOW_DETAIL_CHARS: usize = 300;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ImprovementKind {
    Soul,
    Skill,
}

impl ImprovementKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Soul => "soul",
            Self::Skill => "skill",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "soul" => Some(Self::Soul),
            "skill" => Some(Self::Skill),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ImprovementState {
    Applied,
    Proposed,
    Rejected,
    Reverted,
}

impl ImprovementState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Applied => "applied",
            Self::Proposed => "proposed",
            Self::Rejected => "rejected",
            Self::Reverted => "reverted",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "applied" => Some(Self::Applied),
            "proposed" => Some(Self::Proposed),
            "rejected" => Some(Self::Rejected),
            "reverted" => Some(Self::Reverted),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Improvement {
    pub id: String,
    pub kind: ImprovementKind,
    pub target: String,
    pub target_name: Option<String>,
    pub old_text: String,
    pub new_text: String,
    pub why: String,
    pub evidence: Vec<String>,
    pub state: ImprovementState,
    pub source_agent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_ref: Option<SuggestionSource>,
    pub applied_version: Option<u32>,
    /// Epoch milliseconds.
    pub created_at: i64,
    pub decided_at: Option<i64>,
}

/// An edit that the Improver asks for. `target` is an agent id (soul) or an own-skill id `own:<folder>` (skill).
#[derive(Debug)]
pub struct NewImprovement {
    pub kind: ImprovementKind,
    pub target: String,
    /// The FULL new text.
    pub text: String,
    pub why: String,
    pub evidence: Vec<String>,
    /// The agent of the calling run, when known. It cannot edit its own soul.
    pub caller_agent: Option<String>,
    pub source_ref: Option<SuggestionSource>,
    pub expected_text: Option<String>,
}

/// The current text of a target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TargetText {
    pub kind: ImprovementKind,
    pub target: String,
    pub name: String,
    pub text: String,
    /// The soul version. `None` for a skill.
    pub version: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LowTask {
    pub task_id: String,
    pub title: String,
    pub rating: Option<u8>,
    /// The note of the owner on the rating, if any.
    pub note: Option<String>,
    /// The first 300 characters of the task detail.
    pub detail: String,
}

/// How one agent did in the last 30 days.
#[derive(Debug, Clone, PartialEq)]
pub struct AgentReview {
    pub id: String,
    pub name: String,
    pub tier: String,
    pub department: Option<String>,
    pub tasks: u32,
    pub ratings: u32,
    pub avg_rating: Option<f64>,
    pub low: Vec<LowTask>,
}

fn norm(kind: ImprovementKind, s: &str) -> &str {
    match kind {
        ImprovementKind::Soul => s.trim_end(),
        ImprovementKind::Skill => s.trim(),
    }
}

fn within_limit(kind: ImprovementKind, text: &str) -> bool {
    match kind {
        ImprovementKind::Soul => text.chars().count() <= SOUL_MAX,
        ImprovementKind::Skill => text.len() <= SKILL_MAX_BYTES,
    }
}

const SELECT: &str = "SELECT id, kind, target, target_name, old_text, new_text, why, evidence, state, source_agent, applied_version, created_at, decided_at, source_ref FROM improvements";

fn read(r: &Row<'_>) -> rusqlite::Result<Result<Improvement>> {
    let (kind, state, evidence): (String, String, String) = (r.get(1)?, r.get(8)?, r.get(7)?);
    let applied_version: Option<i64> = r.get(10)?;
    let source_ref = r.get(13)?;
    let row = (r.get(0)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(9)?, r.get(11)?, r.get(12)?);
    Ok((|| {
        Ok(Improvement {
            id: row.0,
            kind: ImprovementKind::parse(&kind).ok_or_else(|| Error::Corrupt("improvement kind".into()))?,
            target: row.1,
            target_name: row.2,
            old_text: row.3,
            new_text: row.4,
            why: row.5,
            evidence: serde_json::from_str(&evidence).map_err(|_| Error::Corrupt("improvement evidence".into()))?,
            state: ImprovementState::parse(&state).ok_or_else(|| Error::Corrupt("improvement state".into()))?,
            source_agent: row.6,
            source_ref: SuggestionSource::decode(source_ref)?,
            applied_version: applied_version.and_then(|v| u32::try_from(v).ok()),
            created_at: row.7,
            decided_at: row.8,
        })
    })())
}

fn load(conn: &Connection, id: &str) -> Result<Improvement> {
    conn.query_row(&format!("{SELECT} WHERE id = ?1"), [id], read).optional()?.ok_or(Error::NotFound { what: "improvement" })?
}

fn refused(message: impl Into<String>) -> Error {
    Error::rejected("REFUSED", message)
}

fn changed_since() -> Error {
    Error::conflict("changed_since", "The target text changed. Compare it with this proposal before making another change.")
}

fn count(conn: &Connection, sql: &str, args: &[&dyn rusqlite::ToSql]) -> Result<i64> {
    Ok(conn.query_row(sql, args, |r| r.get(0))?)
}

fn clean_why_and_evidence(why: &str, evidence: &[String]) -> Result<(String, String)> {
    let why = why.trim();
    if why.is_empty() {
        return Err(Error::invalid("why", "must not be empty"));
    }
    validate::text("why", why, WHY_MAX)?;
    if evidence.len() > EVIDENCE_MAX {
        return Err(Error::invalid("evidence", format!("must have at most {EVIDENCE_MAX} items")));
    }
    for item in evidence {
        validate::text("evidence", item, EVIDENCE_CHARS)?;
    }
    let json = serde_json::to_string(evidence).map_err(|_| Error::invalid("evidence", "is not valid"))?;
    Ok((why.to_owned(), json))
}

impl Store {
    pub(crate) fn skills_root(&self) -> PathBuf {
        self.path.parent().map_or_else(|| PathBuf::from("skills"), |p| p.join("skills"))
    }

    /// The current text of a soul (by agent id) or of an own skill (by `own:<folder>`).
    pub fn improvement_target(&self, kind: ImprovementKind, target: &str) -> Result<TargetText> {
        match kind {
            ImprovementKind::Soul => {
                let a = self.get_agent(target)?;
                Ok(TargetText { kind, target: a.id, name: a.name, text: a.soul, version: Some(a.soul_version) })
            }
            ImprovementKind::Skill => {
                if !target.starts_with(OWN_SKILL_PREFIX) {
                    return Err(Error::NotFound { what: "own skill" });
                }
                if self.archived_skill_ids()?.contains(target) {
                    return Err(Error::conflict("skill_archived", "Restore this skill before editing it."));
                }
                let s = get_own_skill(&self.skills_root(), target)?;
                Ok(TargetText { kind, target: s.id, name: s.name, text: s.body, version: None })
            }
        }
    }

    /// The own skills as `(id, name, description)`.
    pub fn improvement_skills(&self) -> Vec<(String, String, String)> {
        let archived = self.archived_skill_ids().unwrap_or_default();
        list_own_skills(&self.skills_root()).into_iter().filter(|s| !archived.contains(&s.id)).map(|s| (s.id, s.name, s.description)).collect()
    }

    /// Write `text` to the target. A soul gets a new version (its number is returned); a skill keeps `SKILL.backup.md`.
    fn write_target(&self, kind: ImprovementKind, target: &str, text: &str) -> Result<Option<u32>> {
        match kind {
            ImprovementKind::Soul => Ok(Some(self.add_soul_version(target, text)?.version)),
            ImprovementKind::Skill => {
                self.edit_managed_skill(target, OwnSkillPatch { body: Some(text.to_owned()), ..Default::default() })?;
                Ok(None)
            }
        }
    }

    /// Up to 100 rows, newest first. `state` limits the list to one state.
    pub fn list_improvements(&self, state: Option<ImprovementState>, limit: usize) -> Result<Vec<Improvement>> {
        let conn = self.lock();
        let limit = i64::try_from(limit.min(LIST_MAX)).unwrap_or(100);
        let mut stmt = conn.prepare(&format!("{SELECT} WHERE (?1 IS NULL OR state = ?1) ORDER BY created_at DESC, rowid DESC LIMIT ?2"))?;
        stmt.query_map(params![state.map(ImprovementState::as_str), limit], read)?.map(|r| r?).collect()
    }

    pub fn get_improvement(&self, id: &str) -> Result<Improvement> {
        validate::id("id", id)?;
        load(&self.lock(), id)
    }

    /// Queue an edit for the owner. Even a one-line change requires approval.
    /// A refused edit is an `Error::Rejected` with code `REFUSED` and nothing is stored.
    pub fn submit_improvement(&self, new: NewImprovement) -> Result<Improvement> {
        let (why, evidence) = clean_why_and_evidence(&new.why, &new.evidence)?;
        let kind = new.kind;
        if kind == ImprovementKind::Skill && !new.target.starts_with(OWN_SKILL_PREFIX) {
            return Err(refused("only an own skill can change; this skill is read-only"));
        }
        if kind == ImprovementKind::Soul && new.caller_agent.as_deref() == Some(new.target.as_str()) {
            return Err(refused("an agent cannot edit its own soul"));
        }
        let current = match self.improvement_target(kind, &new.target) {
            Ok(c) => c,
            Err(Error::NotFound { .. }) | Err(Error::Invalid { .. }) => return Err(refused("the target does not exist")),
            Err(other) => return Err(other),
        };
        let (old_text, new_text) = (norm(kind, &current.text).to_owned(), norm(kind, &new.text).to_owned());
        if new.expected_text.as_ref().is_some_and(|expected| norm(kind, expected) != old_text) {
            return Err(changed_since());
        }
        if new_text == old_text || !within_limit(kind, &new_text)
            || new_text.chars().any(|c| c.is_control() && c != '\n' && c != '\t') {
            return Err(refused("the text is the same, too long, or has control characters"));
        }
        let now = now_ms();
        let source_ref = new.source_ref.as_ref().map(SuggestionSource::encode).transpose()?;
        let id = new_id();
        let row = {
            let conn = self.lock();
            if let Some(existing) = conn.query_row(
                "SELECT id FROM improvements WHERE state='proposed' AND kind=?1 AND target=?2 AND old_text=?3 AND new_text=?4 AND evidence=?5 AND source_agent IS ?6 AND source_ref IS ?7 LIMIT 1",
                params![kind.as_str(), current.target, old_text, new_text, evidence, new.caller_agent, source_ref],
                |r| r.get::<_, String>(0),
            ).optional()? {
                return load(&conn, &existing);
            }
            conn.execute(
                "INSERT INTO improvements (id, kind, target, target_name, old_text, new_text, why, evidence, state, source_agent, created_at, source_ref)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'proposed', ?9, ?10, ?11)",
                params![id, kind.as_str(), current.target, current.name, old_text, new_text, why, evidence, new.caller_agent, now, source_ref],
            )?;
            prune(&conn)?;
            load(&conn, &id)?
        };
        self.emit(vec![Change::new(Collection::Improvements, &id, ChangeKind::Created)]);
        Ok(row)
    }

    /// The owner approves a proposed row: the new text is written when the target still holds the old text.
    pub fn approve_improvement(&self, id: &str) -> Result<Improvement> {
        let _decision = self.improvement_decision.lock().unwrap_or_else(|e| e.into_inner());
        let row = self.get_improvement(id)?;
        if row.state != ImprovementState::Proposed {
            return Err(Error::conflict("not_proposed", "this improvement is not waiting"));
        }
        let current = self.improvement_target(row.kind, &row.target)?;
        if norm(row.kind, &current.text) != norm(row.kind, &row.old_text) {
            return Err(changed_since());
        }
        let version = self.write_target(row.kind, &row.target, &row.new_text)?;
        self.settle(id, ImprovementState::Applied, version)
    }

    pub fn reject_improvement(&self, id: &str) -> Result<Improvement> {
        let _decision = self.improvement_decision.lock().unwrap_or_else(|e| e.into_inner());
        let row = self.get_improvement(id)?;
        if row.state != ImprovementState::Proposed {
            return Err(Error::conflict("not_proposed", "this improvement is not waiting"));
        }
        self.settle(id, ImprovementState::Rejected, None)
    }

    /// The owner reverts an applied row: the old text is written back as a new version when the target still holds the new text.
    pub fn revert_improvement(&self, id: &str) -> Result<Improvement> {
        let _decision = self.improvement_decision.lock().unwrap_or_else(|e| e.into_inner());
        let row = self.get_improvement(id)?;
        if row.state != ImprovementState::Applied {
            return Err(Error::conflict("not_applied", "this improvement is not applied"));
        }
        let current = self.improvement_target(row.kind, &row.target)?;
        if row.kind == ImprovementKind::Soul && row.applied_version.is_some_and(|version| self.get_agent(&row.target).map_or(true, |agent| agent.soul_version != version)) {
            return Err(changed_since());
        }
        if norm(row.kind, &current.text) != norm(row.kind, &row.new_text) {
            return Err(changed_since());
        }
        self.write_target(row.kind, &row.target, &row.old_text)?;
        self.settle(id, ImprovementState::Reverted, None)
    }

    fn settle(&self, id: &str, state: ImprovementState, version: Option<u32>) -> Result<Improvement> {
        let row = {
            let conn = self.lock();
            conn.execute(
                "UPDATE improvements SET state = ?2, decided_at = ?3, applied_version = COALESCE(?4, applied_version) WHERE id = ?1",
                params![id, state.as_str(), now_ms(), version],
            )?;
            load(&conn, id)?
        };
        self.emit(vec![Change::new(Collection::Improvements, id, ChangeKind::Updated)]);
        Ok(row)
    }

    /// How each agent did in the last 30 days (by `updated_at` of its tasks), for the Improver.
    pub fn agent_reviews(&self) -> Result<Vec<AgentReview>> {
        let agents = self.list_agents()?;
        let since = now_ms() - REVIEW_DAYS_MS;
        let conn = self.lock();
        let mut out = Vec::with_capacity(agents.len());
        for a in agents {
            let tasks = count(&conn, "SELECT COUNT(*) FROM tasks WHERE agent_id = ?1 AND updated_at >= ?2", &[&a.id, &since])?;
            let (ratings, avg): (i64, Option<f64>) = conn.query_row(
                "SELECT COUNT(rating), AVG(rating) FROM tasks WHERE agent_id = ?1 AND updated_at >= ?2 AND rating IS NOT NULL",
                params![a.id, since],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let mut stmt = conn.prepare(
                "SELECT id, title, rating, detail, rating_note FROM tasks WHERE agent_id = ?1 AND updated_at >= ?2 AND (rating IN (1, 2) OR rating_note IS NOT NULL) ORDER BY updated_at DESC, rowid DESC LIMIT ?3",
            )?;
            let low = stmt
                .query_map(params![a.id, since, LOW_MAX], |r| {
                    let detail: String = r.get(3)?;
                    Ok(LowTask { task_id: r.get(0)?, title: r.get(1)?, rating: r.get(2)?, note: r.get(4)?, detail: detail.chars().take(LOW_DETAIL_CHARS).collect() })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            out.push(AgentReview {
                id: a.id,
                name: a.name,
                tier: a.tier.as_str().to_owned(),
                department: a.department,
                tasks: u32::try_from(tasks).unwrap_or(0),
                ratings: u32::try_from(ratings).unwrap_or(0),
                avg_rating: avg,
                low,
            });
        }
        Ok(out)
    }
}

/// Keep at most [`IMPROVEMENTS_MAX`] rows. The oldest settled rows go; a proposed row stays.
fn prune(conn: &Connection) -> Result<()> {
    let total = count(conn, "SELECT COUNT(*) FROM improvements", &[])?;
    let extra = total - i64::try_from(IMPROVEMENTS_MAX).unwrap_or(500);
    if extra > 0 {
        conn.execute(
            "DELETE FROM improvements WHERE id IN (SELECT id FROM improvements WHERE state <> 'proposed' ORDER BY created_at, rowid LIMIT ?1)",
            [extra],
        )?;
    }
    Ok(())
}
