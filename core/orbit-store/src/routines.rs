//! Routines (ADR-026): a prompt that one agent should run on a schedule. The store keeps the definition and the
//! run records only. `nextRunAt` is always null here. The sidecar evaluates schedule triggers on its own timer.
use crate::{
    Change, ChangeKind, Collection, Error, Result, Store, new_id,
    runs::{RunResult, ser_iso_opt},
    tasks::double_option,
    time::now_ms,
    validate::{self, PROMPT_MAX, TITLE_MAX},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

pub const MAX_ROUTINES: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Routine {
    pub id: String,
    pub name: String,
    /// The schedule text (ADR-013). The store does not parse it.
    pub schedule: String,
    pub agent_id: Option<String>,
    pub prompt: String,
    pub paused: bool,
    #[serde(serialize_with = "crate::agents::ser_iso")]
    pub updated_at: i64,
    #[serde(serialize_with = "ser_iso_opt")]
    pub last_run_at: Option<i64>,
    pub last_result: Option<RunResult>,
    /// Always null until a scheduler exists.
    pub next_run_at: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewRoutine {
    pub name: String,
    pub schedule: String,
    pub prompt: String,
    #[serde(default)]
    pub agent_id: Option<String>,
}

/// A change to a routine. A field that is absent stays. `agentId` takes `null` to clear.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoutinePatch {
    pub name: Option<String>,
    pub schedule: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub agent_id: Option<Option<String>>,
    pub prompt: Option<String>,
    pub paused: Option<bool>,
}

const ROUTINE_SELECT: &str = "SELECT id, name, schedule, agent_id, prompt, paused,
    (SELECT started_at FROM automation_runs r WHERE r.routine_id = rt.id ORDER BY started_at DESC, rowid DESC LIMIT 1),
    (SELECT result FROM automation_runs r WHERE r.routine_id = rt.id ORDER BY started_at DESC, rowid DESC LIMIT 1),
    rt.updated_at
    FROM routines rt";

fn read_routine(row: &rusqlite::Row<'_>) -> rusqlite::Result<Result<Routine>> {
    let result: Option<String> = row.get(7)?;
    let updated_at = row.get(8)?;
    let (id, name, schedule, agent_id, prompt, paused, last_run_at) = (row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?);
    Ok((|| {
        Ok(Routine {
            id,
            name,
            schedule,
            agent_id,
            prompt,
            paused,
            updated_at,
            last_run_at,
            last_result: result.as_deref().map(RunResult::parse).transpose()?,
            next_run_at: None,
        })
    })())
}

fn load(conn: &Connection, id: &str) -> Result<Routine> {
    conn.query_row(&format!("{ROUTINE_SELECT} WHERE id = ?1"), [id], read_routine).optional()?.ok_or(Error::NotFound { what: "routine" })?
}

fn check_agent(conn: &Connection, agent_id: Option<&str>) -> Result<()> {
    let Some(id) = agent_id else { return Ok(()) };
    validate::id("agentId", id)?;
    let found: bool = conn.query_row("SELECT EXISTS (SELECT 1 FROM agents WHERE id = ?1)", [id], |r| r.get(0))?;
    if found { Ok(()) } else { Err(Error::invalid("agentId", "no agent has this id")) }
}

pub(crate) fn list_all(conn: &Connection) -> Result<Vec<Routine>> {
    let mut stmt = conn.prepare(&format!("{ROUTINE_SELECT} ORDER BY created_at, rowid"))?;
    stmt.query_map([], read_routine)?.map(|r| r?).collect()
}

impl Store {
    pub fn list_routines(&self) -> Result<Vec<Routine>> {
        list_all(&self.lock())
    }

    pub fn get_routine(&self, id: &str) -> Result<Routine> {
        validate::id("id", id)?;
        load(&self.lock(), id)
    }

    /// A new routine is not paused.
    pub fn create_routine(&self, input: NewRoutine) -> Result<Routine> {
        let name = validate::line("name", &input.name, TITLE_MAX)?;
        let schedule = validate::schedule("schedule", &input.schedule)?;
        let prompt = validate::body("prompt", &input.prompt, PROMPT_MAX)?;
        let (id, now) = (new_id(), now_ms());
        let routine = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let count: i64 = tx.query_row("SELECT COUNT(*) FROM routines", [], |r| r.get(0))?;
            if usize::try_from(count).unwrap_or(usize::MAX) >= MAX_ROUTINES {
                return Err(Error::conflict("limit_reached", format!("at most {MAX_ROUTINES} routines")));
            }
            check_agent(&tx, input.agent_id.as_deref())?;
            tx.execute(
                "INSERT INTO routines (id, name, schedule, agent_id, prompt, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
                params![id, name, schedule, input.agent_id, prompt, now],
            )?;
            tx.commit()?;
            load(&conn, &id)?
        };
        self.emit(vec![Change::new(Collection::Routines, &id, ChangeKind::Created)]);
        Ok(routine)
    }

    pub fn update_routine(&self, id: &str, patch: RoutinePatch) -> Result<Routine> {
        validate::id("id", id)?;
        let name = patch.name.as_deref().map(|v| validate::line("name", v, TITLE_MAX)).transpose()?;
        let schedule = patch.schedule.as_deref().map(|v| validate::schedule("schedule", v)).transpose()?;
        let prompt = patch.prompt.as_deref().map(|v| validate::body("prompt", v, PROMPT_MAX)).transpose()?;
        let routine = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let current = load(&tx, id)?;
            if let Some(agent) = &patch.agent_id {
                check_agent(&tx, agent.as_deref())?;
            }
            tx.execute(
                "UPDATE routines SET name = ?2, schedule = ?3, agent_id = ?4, prompt = ?5, paused = ?6, updated_at = ?7 WHERE id = ?1",
                params![
                    id,
                    name.unwrap_or(current.name),
                    schedule.unwrap_or(current.schedule),
                    patch.agent_id.unwrap_or(current.agent_id),
                    prompt.unwrap_or(current.prompt),
                    patch.paused.unwrap_or(current.paused),
                    now_ms()
                ],
            )?;
            tx.commit()?;
            load(&conn, id)?
        };
        self.emit(vec![Change::new(Collection::Routines, id, ChangeKind::Updated)]);
        Ok(routine)
    }

    /// Delete a routine. Its run records go with it.
    pub fn delete_routine(&self, id: &str) -> Result<()> {
        validate::id("id", id)?;
        if self.lock().execute("DELETE FROM routines WHERE id = ?1", [id])? == 0 {
            return Err(Error::NotFound { what: "routine" });
        }
        self.emit(vec![Change::new(Collection::Routines, id, ChangeKind::Deleted)]);
        Ok(())
    }
}
