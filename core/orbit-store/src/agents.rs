use crate::{
    Change, ChangeKind, Collection, Error, Result, Store, new_id,
    time::now_ms,
    validate::{self, MODEL_MAX, NAME_MAX, ROLE_MAX},
};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

/// A string enum with serde names and database names that match.
macro_rules! string_enum {
    ($(#[$m:meta])* $name:ident { $($variant:ident => $text:literal),+ $(,)? }) => {
        $(#[$m])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
        pub enum $name { $(#[serde(rename = $text)] $variant),+ }
        impl $name {
            pub fn as_str(self) -> &'static str { match self { $(Self::$variant => $text),+ } }
            pub(crate) fn parse(s: &str) -> Result<Self> {
                match s { $($text => Ok(Self::$variant),)+ other => Err(Error::Corrupt(format!("unknown {} value in the file: {other}", stringify!($name)))) }
            }
        }
    };
}
pub(crate) use string_enum;

/// The inert value of the old `agents.kit` column. The column stays (NOT NULL) but nothing reads it.
const INERT_KIT: &str = "think";
string_enum!(
    /// A label for the org canvas. At most one agent is the `ceo`.
    AgentTier { Ceo => "ceo", Manager => "manager", Agent => "agent" }
);
string_enum!(AgentStatus { Idle => "idle", Working => "working", Paused => "paused", Failed => "failed" });
string_enum!(
    /// Who made an agent (ADR-181, S5): the owner, or the CEO at once. The owner can list and remove the agents of the CEO.
    AgentOrigin { Owner => "owner", Ceo => "ceo" }
);

/// The text of a soul save: `{ "text": "..." }`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SoulText {
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoulVersion {
    pub version: u32,
    pub text: String,
    /// Epoch milliseconds.
    pub saved_at: i64,
}

pub(crate) fn ser_iso<S: serde::Serializer>(ms: &i64, s: S) -> std::result::Result<S::Ok, S::Error> {
    s.serialize_str(&crate::time::iso(*ms))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Agent {
    pub id: String,
    pub name: String,
    pub role: String,
    pub status: AgentStatus,
    pub model: Option<String>,
    pub reports_to: Option<String>,
    pub tier: AgentTier,
    pub department: Option<String>,
    pub soul_version: u32,
    /// Markdown text of the newest soul version.
    pub soul: String,
    pub browser: bool,
    pub folder_grants: Vec<String>,
    pub skill_ids: Vec<String>,
    /// How many task runs of this agent may be active at the same time, 1 to 10.
    pub max_runs: u32,
    /// Who made the agent.
    pub created_by: AgentOrigin,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewAgent {
    pub name: String,
    pub role: String,
    #[serde(default)]
    pub reports_to: Option<String>,
    #[serde(default)]
    pub soul: Option<String>,
    #[serde(default)]
    pub tier: Option<AgentTier>,
    #[serde(default)]
    pub department: Option<String>,
    /// 1 to 10. Absent means [`DEFAULT_MAX_RUNS`].
    #[serde(default)]
    pub max_runs: Option<i64>,
}

/// A change to an agent. A field that is absent stays. `model`, `reportsTo` and `department` take `null` to clear.
/// The soul has its own call ([`Store::add_soul_version`]) so versions only grow.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentPatch {
    pub name: Option<String>,
    pub role: Option<String>,
    /// Only `idle` and `paused` can be set here. An agent run sets `working` and `failed` (later).
    pub status: Option<AgentStatus>,
    #[serde(default, deserialize_with = "crate::tasks::double_option")]
    pub model: Option<Option<String>>,
    #[serde(default, deserialize_with = "crate::tasks::double_option")]
    pub reports_to: Option<Option<String>>,
    #[serde(default)]
    pub tier: Option<AgentTier>,
    #[serde(default, deserialize_with = "crate::tasks::double_option")]
    pub department: Option<Option<String>>,
    pub browser: Option<bool>,
    pub folder_grants: Option<Vec<String>>,
    pub skill_ids: Option<Vec<String>>,
    /// 1 to 10.
    pub max_runs: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentUsage {
    pub tokens_today: u64,
    pub tasks_done_today: u64,
    pub open_jobs: u64,
}

const DEPARTMENT_MAX: usize = 40;
/// The capacity of an agent that has none set.
pub const DEFAULT_MAX_RUNS: u32 = 3;
pub const MAX_RUNS_LIMIT: u32 = 10;
const DAY_MS: i64 = 86_400_000;
pub(crate) const AGENT_SELECT: &str = "SELECT a.id, a.name, a.role, a.status, a.model, a.reports_to, a.browser,
        a.folder_grants, a.skill_ids, s.version, s.body, a.tier, a.department, a.max_runs, a.created_by
    FROM agents a JOIN agent_souls s ON s.agent_id = a.id
        AND s.version = (SELECT MAX(version) FROM agent_souls WHERE agent_id = a.id)";

fn json_list(raw: &str, what: &str) -> Result<Vec<String>> {
    serde_json::from_str(raw).map_err(|_| Error::Corrupt(format!("{what} is not a list")))
}

pub(crate) fn read_agent(row: &rusqlite::Row<'_>) -> rusqlite::Result<Result<Agent>> {
    let status: String = row.get(3)?;
    let (grants, skills): (String, String) = (row.get(7)?, row.get(8)?);
    let (id, name, role, model, reports_to) = (row.get(0)?, row.get(1)?, row.get(2)?, row.get(4)?, row.get(5)?);
    let (browser, soul_version, soul): (bool, u32, String) = (row.get(6)?, row.get(9)?, row.get(10)?);
    let (tier, department): (String, Option<String>) = (row.get(11)?, row.get(12)?);
    let max_runs: u32 = row.get(13)?;
    let created_by: String = row.get(14)?;
    Ok((|| {
        Ok(Agent {
            id,
            name,
            role,
            status: AgentStatus::parse(&status)?,
            model,
            reports_to,
            tier: AgentTier::parse(&tier)?,
            department,
            soul_version,
            soul,
            browser,
            folder_grants: json_list(&grants, "folder grants")?,
            skill_ids: json_list(&skills, "skill ids")?,
            max_runs,
            created_by: AgentOrigin::parse(&created_by)?,
        })
    })())
}

pub(crate) fn load(conn: &Connection, id: &str) -> Result<Agent> {
    conn.query_row(&format!("{AGENT_SELECT} WHERE a.id = ?1"), [id], read_agent)
        .optional()?
        .ok_or(Error::NotFound { what: "agent" })?
}

pub(crate) fn exists(conn: &Connection, id: &str) -> Result<bool> {
    Ok(conn.query_row("SELECT EXISTS (SELECT 1 FROM agents WHERE id = ?1)", [id], |r| r.get(0))?)
}

/// True when making `manager` the manager of `agent` would close a loop (or `manager` is `agent`).
fn would_loop(conn: &Connection, agent: &str, manager: &str) -> Result<bool> {
    let mut current = manager.to_owned();
    for _ in 0..10_000 {
        if current == agent {
            return Ok(true);
        }
        let next: Option<String> =
            conn.query_row("SELECT reports_to FROM agents WHERE id = ?1", [&current], |r| r.get(0)).optional()?.flatten();
        match next {
            Some(n) => current = n,
            None => return Ok(false),
        }
    }
    Err(Error::Corrupt("the manager chain does not end".into()))
}

/// The manager rules of `update_agent`: the manager exists, and the link makes no loop.
pub(crate) fn check_manager(conn: &Connection, agent: &str, manager: &str) -> Result<()> {
    if !exists(conn, manager)? {
        return Err(Error::invalid("reportsTo", "no agent has this id"));
    }
    if would_loop(conn, agent, manager)? {
        return Err(Error::conflict("manager_loop", "an agent cannot report to itself or to its own reports"));
    }
    Ok(())
}

/// A capacity: 1 to 10.
pub(crate) fn max_runs(value: i64) -> Result<u32> {
    u32::try_from(value)
        .ok()
        .filter(|n| (1..=MAX_RUNS_LIMIT).contains(n))
        .ok_or_else(|| Error::invalid("maxRuns", format!("maxRuns must be a whole number from 1 to {MAX_RUNS_LIMIT}")))
}

/// A department: trimmed, 1 to 40 characters. An empty text means none.
fn department(value: &str) -> Result<Option<String>> {
    if value.trim().is_empty() { Ok(None) } else { validate::line("department", value, DEPARTMENT_MAX).map(Some) }
}

/// Only one agent is the CEO. `agent` is the agent that takes the tier, if it exists already.
fn check_ceo(conn: &Connection, agent: Option<&str>) -> Result<()> {
    let taken: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM agents WHERE tier = 'ceo' AND id IS NOT ?1)",
        [agent],
        |r| r.get(0),
    )?;
    if taken {
        return Err(Error::conflict("ceo_exists", "Only one agent can be the CEO"));
    }
    Ok(())
}

/// A new agent after the input rules ran.
pub(crate) struct CheckedAgent {
    pub(crate) name: String,
    pub(crate) role: String,
    pub(crate) reports_to: Option<String>,
    pub(crate) soul: String,
    pub(crate) tier: AgentTier,
    pub(crate) department: Option<String>,
    pub(crate) max_runs: u32,
}

impl NewAgent {
    pub(crate) fn checked(self) -> Result<CheckedAgent> {
        let name = validate::line("name", &self.name, NAME_MAX)?;
        let role = validate::line_or_empty("role", &self.role, ROLE_MAX)?;
        let soul = validate::soul("soul", self.soul.as_deref().unwrap_or_default())?;
        if let Some(manager) = &self.reports_to {
            validate::id("reportsTo", manager)?;
        }
        let department = self.department.as_deref().map(department).transpose()?.flatten();
        let max_runs = self.max_runs.map(max_runs).transpose()?.unwrap_or(DEFAULT_MAX_RUNS);
        Ok(CheckedAgent { name, role, reports_to: self.reports_to, soul, tier: self.tier.unwrap_or(AgentTier::Agent), department, max_runs })
    }
}

/// Agent names are unique, ignoring case and spaces around the name. The agent files (ADR-159) need it: a second agent with the same name
/// would be a problem file. `except` is the agent that keeps its own name.
fn check_name_free(conn: &Connection, name: &str, except: Option<&str>) -> Result<()> {
    let wanted = name.trim().to_lowercase();
    let mut stmt = conn.prepare("SELECT id, name FROM agents")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    if rows.iter().any(|(id, n)| Some(id.as_str()) != except && n.trim().to_lowercase() == wanted) {
        return Err(Error::conflict("name_taken", format!("An agent is already named \"{}\". Choose another name.", name.trim())));
    }
    Ok(())
}

/// Insert the agent and its soul version 1. Every other field takes its default.
pub(crate) fn insert_agent(tx: &Transaction<'_>, a: &CheckedAgent) -> Result<String> {
    check_name_free(tx, &a.name, None)?;
    let (id, now) = (new_id(), now_ms());
    if a.tier == AgentTier::Ceo {
        check_ceo(tx, None)?;
    }
    tx.execute(
        "INSERT INTO agents (id, name, role, kit, tier, department, max_runs, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
        params![id, a.name, a.role, INERT_KIT, a.tier.as_str(), a.department, a.max_runs, now],
    )?;
    insert_soul(tx, &id, 1, &a.soul, now)?;
    if let Some(manager) = &a.reports_to {
        check_manager(tx, &id, manager)?;
        tx.execute("UPDATE agents SET reports_to = ?2 WHERE id = ?1", params![id, manager])?;
    }
    Ok(id)
}

fn json(list: &[String]) -> String {
    serde_json::to_string(list).unwrap_or_else(|_| "[]".into())
}

pub(crate) fn insert_soul(tx: &Transaction<'_>, id: &str, version: u32, text: &str, at: i64) -> Result<()> {
    tx.execute(
        "INSERT INTO agent_souls (agent_id, version, personality, how_it_works, rules, lessons, body, saved_at) VALUES (?1, ?2, '', '', '', '', ?3, ?4)",
        params![id, version, text, at],
    )?;
    Ok(())
}

/// Delete the row of an agent and say what changed. Rows that name the agent keep their data and lose the link.
pub(crate) fn delete_rows(tx: &Transaction<'_>, id: &str) -> Result<Vec<Change>> {
    let mut changes = vec![Change::new(Collection::Agents, id, ChangeKind::Deleted)];
    for (sql, collection) in [
        ("SELECT EXISTS (SELECT 1 FROM tasks WHERE agent_id = ?1)", Collection::Tasks),
        ("SELECT EXISTS (SELECT 1 FROM workflow_steps WHERE agent_id = ?1)", Collection::Workflows),
        ("SELECT EXISTS (SELECT 1 FROM routines WHERE agent_id = ?1)", Collection::Routines),
        ("SELECT EXISTS (SELECT 1 FROM plugin_agents WHERE agent_id = ?1)", Collection::Plugins),
        ("SELECT EXISTS (SELECT 1 FROM agents WHERE id = ?1 AND skill_ids != '[]')", Collection::Skills),
    ] {
        if tx.query_row(sql, [id], |r| r.get::<_, bool>(0))? {
            changes.push(Change { collection, id: None, kind: ChangeKind::Updated });
        }
    }
    if tx.execute("DELETE FROM agents WHERE id = ?1", [id])? == 0 {
        return Err(Error::NotFound { what: "agent" });
    }
    Ok(changes)
}

pub(crate) fn list_all(conn: &Connection) -> Result<Vec<Agent>> {
    let mut stmt = conn.prepare(&format!("{AGENT_SELECT} ORDER BY a.created_at, a.rowid"))?;
    stmt.query_map([], read_agent)?.map(|r| r?).collect()
}

impl Store {
    pub fn list_agents(&self) -> Result<Vec<Agent>> {
        list_all(&self.lock())
    }

    pub fn get_agent(&self, id: &str) -> Result<Agent> {
        validate::id("id", id)?;
        load(&self.lock(), id)
    }

    pub fn create_agent(&self, input: NewAgent) -> Result<Agent> {
        let checked = input.checked()?;
        let agent = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let id = insert_agent(&tx, &checked)?;
            let undo = self.files_write(&tx, &id, true)?; // files first, then the database
            if let Err(err) = tx.commit() {
                self.files_undo(undo);
                return Err(err.into());
            }
            load(&conn, &id)?
        };
        self.emit(vec![Change::new(Collection::Agents, &agent.id, ChangeKind::Created)]);
        Ok(agent)
    }

    pub fn update_agent(&self, id: &str, patch: AgentPatch) -> Result<Agent> {
        validate::id("id", id)?;
        let name = patch.name.as_deref().map(|v| validate::line("name", v, NAME_MAX)).transpose()?;
        let role = patch.role.as_deref().map(|v| validate::line_or_empty("role", v, ROLE_MAX)).transpose()?;
        let model = match &patch.model {
            Some(Some(m)) => Some(Some(validate::line("model", m, MODEL_MAX)?)),
            other => other.clone(),
        };
        let dept = match &patch.department {
            Some(Some(d)) => Some(department(d)?),
            Some(None) => Some(None),
            None => None,
        };
        if let Some(Some(m)) = &patch.reports_to {
            validate::id("reportsTo", m)?;
        }
        if matches!(patch.status, Some(AgentStatus::Working | AgentStatus::Failed)) {
            return Err(Error::invalid("status", "only idle and paused can be set here"));
        }
        let runs = patch.max_runs.map(max_runs).transpose()?;
        let grants = patch.folder_grants.as_deref().map(validate::grants).transpose()?;
        let skills = patch.skill_ids.as_deref().map(validate::skill_ids).transpose()?;
        let agent = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let current = load(&tx, id)?;
            if let Some(Some(manager)) = &patch.reports_to {
                check_manager(&tx, id, manager)?;
            }
            if patch.tier == Some(AgentTier::Ceo) {
                check_ceo(&tx, Some(id))?;
            }
            if let Some(new_name) = &name {
                check_name_free(&tx, new_name, Some(id))?;
            }
            // Pause and resume: `idle` only undoes a pause. It never hides a failed or working agent.
            let status = match patch.status {
                Some(AgentStatus::Paused) => AgentStatus::Paused,
                Some(AgentStatus::Idle) if current.status == AgentStatus::Paused => AgentStatus::Idle,
                _ => current.status,
            };
            tx.execute(
                "UPDATE agents SET name = ?2, role = ?3, status = ?4, model = ?5, reports_to = ?6,
                    browser = ?7, folder_grants = ?8, skill_ids = ?9, updated_at = ?10, tier = ?11, department = ?12, max_runs = ?13 WHERE id = ?1",
                params![
                    id,
                    name.unwrap_or(current.name),
                    role.unwrap_or(current.role),
                    status.as_str(),
                    model.unwrap_or(current.model),
                    patch.reports_to.unwrap_or(current.reports_to),
                    patch.browser.unwrap_or(current.browser),
                    json(&grants.unwrap_or(current.folder_grants)),
                    json(&skills.unwrap_or(current.skill_ids)),
                    now_ms(),
                    patch.tier.unwrap_or(current.tier).as_str(),
                    dept.unwrap_or(current.department),
                    runs.unwrap_or(current.max_runs),
                ],
            )?;
            let undo = self.files_write(&tx, id, false)?;
            if let Err(err) = tx.commit() {
                self.files_undo(undo);
                return Err(err.into());
            }
            load(&conn, id)?
        };
        let mut changes = vec![Change::new(Collection::Agents, id, ChangeKind::Updated)];
        if patch.skill_ids.is_some() {
            // The agents of a skill come from `skill_ids`, so the skill list changed too.
            changes.push(Change { collection: Collection::Skills, id: None, kind: ChangeKind::Updated });
        }
        self.emit(changes);
        Ok(agent)
    }

    /// Delete an agent. Its soul versions go with it. Tasks and reports that pointed at it stay and lose the link.
    /// The agent folder goes too. It is refused when the folder holds files that Orbit did not make.
    pub fn delete_agent(&self, id: &str) -> Result<()> {
        validate::id("id", id)?;
        let changes = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            self.files_check_delete(id)?;
            let reports: Vec<String> = tx.prepare("SELECT id FROM agents WHERE reports_to = ?1")?.query_map([id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            let changes = delete_rows(&tx, id)?;
            // The reports lost their manager: their files say so, or the next reconcile would drop them.
            let mut undos = Vec::new();
            for report in &reports {
                match self.files_write(&tx, report, false) {
                    Ok(undo) => undos.push(undo),
                    Err(err) => {
                        undos.into_iter().for_each(|u| self.files_undo(u));
                        return Err(err);
                    }
                }
            }
            let done = self.files_remove(id).and_then(|()| Ok(tx.commit()?));
            if let Err(err) = done {
                undos.into_iter().for_each(|u| self.files_undo(u));
                return Err(err);
            }
            changes
        };
        self.emit(changes);
        Ok(())
    }

    /// All versions of the soul, newest first.
    pub fn soul_versions(&self, id: &str) -> Result<Vec<SoulVersion>> {
        validate::id("id", id)?;
        let conn = self.lock();
        if !exists(&conn, id)? {
            return Err(Error::NotFound { what: "agent" });
        }
        let mut stmt = conn.prepare("SELECT version, body, saved_at FROM agent_souls WHERE agent_id = ?1 ORDER BY version DESC")?;
        let rows = stmt.query_map([id], |r| Ok(SoulVersion { version: r.get(0)?, text: r.get(1)?, saved_at: r.get(2)? }))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Save the soul as a new version. A soul equal to the current one is a conflict, not a new version.
    pub fn add_soul_version(&self, id: &str, text: &str) -> Result<SoulVersion> {
        validate::id("id", id)?;
        let soul = validate::soul("text", text)?;
        let now = now_ms();
        let saved = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let current = load(&tx, id)?;
            if current.soul == soul {
                return Err(Error::conflict("soul_unchanged", "the soul did not change"));
            }
            let version = current.soul_version + 1;
            insert_soul(&tx, id, version, &soul, now)?;
            tx.execute("UPDATE agents SET updated_at = ?2 WHERE id = ?1", params![id, now])?;
            let undo = self.files_write(&tx, id, true)?;
            if let Err(err) = tx.commit() {
                self.files_undo(undo);
                return Err(err.into());
            }
            SoulVersion { version, text: soul, saved_at: now }
        };
        self.emit(vec![Change::new(Collection::Agents, id, ChangeKind::Updated)]);
        Ok(saved)
    }

    /// The agent of a task, its capacity and the ids of all its tasks that are not terminal (not `done`, not `failed`), oldest first.
    /// A task with no agent, or no task at all, gives `(None, 0, [])`: no limit applies.
    pub fn agent_capacity(&self, task_id: &str) -> Result<(Option<String>, u32, Vec<String>)> {
        let conn = self.lock();
        let agent: Option<String> =
            conn.query_row("SELECT agent_id FROM tasks WHERE id = ?1", [task_id], |r| r.get(0)).optional()?.flatten();
        let Some(agent) = agent else { return Ok((None, 0, Vec::new())) };
        let max_runs: u32 = conn.query_row("SELECT max_runs FROM agents WHERE id = ?1", [&agent], |r| r.get(0))?;
        let ids = conn
            .prepare("SELECT id FROM tasks WHERE agent_id = ?1 AND state NOT IN ('done', 'failed') ORDER BY created_at, rowid")?
            .query_map([&agent], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<String>>>()?;
        Ok((Some(agent), max_runs, ids))
    }

    /// Usage of one agent. `tokens_today` is 0 until a model runs. "Today" is the last 24 hours.
    pub fn agent_usage(&self, id: &str) -> Result<AgentUsage> {
        validate::id("id", id)?;
        let conn = self.lock();
        if !exists(&conn, id)? {
            return Err(Error::NotFound { what: "agent" });
        }
        let count = |sql: &str, args: &[&dyn rusqlite::ToSql]| -> Result<u64> { Ok(u64::try_from(conn.query_row(sql, args, |r| r.get::<_, i64>(0))?).unwrap_or(0)) };
        let since = now_ms() - DAY_MS;
        Ok(AgentUsage {
            tokens_today: 0,
            tasks_done_today: count("SELECT COUNT(*) FROM tasks WHERE agent_id = ?1 AND state = 'done' AND updated_at >= ?2", &[&id, &since])?,
            open_jobs: count("SELECT COUNT(*) FROM tasks WHERE agent_id = ?1 AND state NOT IN ('done', 'failed')", &[&id])?,
        })
    }
}
