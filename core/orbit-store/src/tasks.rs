use crate::{
    Change, ChangeKind, Collection, Error, Result, Store,
    agents::{ser_iso, string_enum},
    new_id,
    time::now_ms,
    validate::{self, DETAIL_MAX, NOTE_MAX, TITLE_MAX},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Deserializer, Serialize};

string_enum!(
    /// A task state is a lane of the Board.
    TaskState {
        Queued => "queued",
        Running => "running",
        NeedsYou => "needs-you",
        Held => "held",
        Done => "done",
        Failed => "failed",
    }
);

impl TaskState {
    fn label(self) -> &'static str {
        match self {
            Self::NeedsYou => "Needs you",
            Self::Queued => "Queued",
            Self::Running => "Running",
            Self::Held => "Quiet",
            Self::Done => "Done",
            Self::Failed => "Failed",
        }
    }
}

/// The moves the owner may make by hand. Only an agent run makes a task `running` or `failed`.
/// Keep this table equal to `ALLOWED` in `web/src/orbit/helpers/transitions.ts`.
pub fn can_move(from: TaskState, to: TaskState) -> bool {
    use TaskState::{Done, Failed, Held, NeedsYou, Queued, Running};
    matches!(
        (from, to),
        (NeedsYou, Queued | Done) | (Queued, Held | Done) | (Running, Held) | (Held, Queued | Done) | (Done, Queued) | (Failed, Queued | Done)
    )
}

/// Lanes written by the run and workflow synchronizers.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TaskRunLane {
    Running,
    NeedsYou,
    Held,
    Done,
    Failed,
}

impl From<TaskRunLane> for TaskState {
    fn from(lane: TaskRunLane) -> Self {
        match lane {
            TaskRunLane::Running => Self::Running,
            TaskRunLane::NeedsYou => Self::NeedsYou,
            TaskRunLane::Held => Self::Held,
            TaskRunLane::Done => Self::Done,
            TaskRunLane::Failed => Self::Failed,
        }
    }
}

/// Reads `null` as `Some(None)` and a missing field as `None`.
pub(crate) fn double_option<'de, T: Deserialize<'de>, D: Deserializer<'de>>(d: D) -> std::result::Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(d).map(Some)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub title: String,
    pub detail: String,
    pub agent_id: Option<String>,
    pub state: TaskState,
    pub labels: Vec<String>,
    pub plan_id: Option<String>,
    pub rating: Option<u8>,
    pub rating_note: Option<String>,
    pub parent_id: Option<String>,
    #[serde(serialize_with = "ser_iso")]
    pub created_at: i64,
    #[serde(serialize_with = "ser_iso")]
    pub updated_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewTask {
    pub title: String,
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub agent_id: Option<String>,
    #[serde(default)]
    pub labels: Option<Vec<String>>,
    /// The task that made this one. It must exist. No route changes it later.
    #[serde(default)]
    pub parent_id: Option<String>,
}

/// A change to a task. A field that is absent stays. `agentId`, `rating` and `ratingNote` take `null` to clear. A blank `ratingNote` clears it too.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskPatch {
    pub claim_queued_at: Option<String>,
    pub title: Option<String>,
    pub detail: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub agent_id: Option<Option<String>>,
    pub state: Option<TaskState>,
    pub labels: Option<Vec<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub rating: Option<Option<u8>>,
    #[serde(default, deserialize_with = "double_option")]
    pub rating_note: Option<Option<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TaskEvent {
    pub id: String,
    #[serde(serialize_with = "ser_iso")]
    pub at: i64,
    pub kind: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDetail {
    pub task_id: String,
    /// The final report of an agent run. `null` until a run writes one (later milestone).
    pub report: Option<String>,
    pub events: Vec<TaskEvent>,
    /// File snapshots of agent edits. Empty until the tool engine exists (later milestone).
    pub checkpoints: Vec<serde_json::Value>,
}

const RATING_NOTE_MAX: usize = 500;

const TASK_SELECT: &str = "SELECT id, title, detail, agent_id, state, labels, plan_id, rating, created_at, updated_at, parent_id, rating_note FROM tasks";

fn read_task(row: &rusqlite::Row<'_>) -> rusqlite::Result<Result<Task>> {
    let (state, labels): (String, String) = (row.get(4)?, row.get(5)?);
    let (id, title, detail, agent_id, plan_id, rating) = (row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(6)?, row.get(7)?);
    let (created_at, updated_at) = (row.get(8)?, row.get(9)?);
    let (parent_id, rating_note) = (row.get(10)?, row.get(11)?);
    Ok((|| {
        Ok(Task {
            id,
            title,
            detail,
            agent_id,
            state: TaskState::parse(&state)?,
            labels: serde_json::from_str(&labels).map_err(|_| Error::Corrupt("labels are not a list".into()))?,
            plan_id,
            rating,
            rating_note,
            parent_id,
            created_at,
            updated_at,
        })
    })())
}

pub(crate) fn load(conn: &Connection, id: &str) -> Result<Task> {
    conn.query_row(&format!("{TASK_SELECT} WHERE id = ?1"), [id], read_task).optional()?.ok_or(Error::NotFound { what: "task" })?
}

fn check_agent(conn: &Connection, agent_id: Option<&str>) -> Result<()> {
    let Some(id) = agent_id else { return Ok(()) };
    validate::id("agentId", id)?;
    let found: bool = conn.query_row("SELECT EXISTS (SELECT 1 FROM agents WHERE id = ?1)", [id], |r| r.get(0))?;
    if found { Ok(()) } else { Err(Error::invalid("agentId", "no agent has this id")) }
}

/// The most tasks in one parent chain, the task itself included.
const CHAIN_MAX: usize = 10;

fn check_parent(conn: &Connection, parent_id: Option<&str>) -> Result<()> {
    let Some(first) = parent_id else { return Ok(()) };
    validate::id("parentId", first)?;
    // The walk is bounded, so a loop in bad data cannot hang it. The new task joins the chain, so a parent chain of CHAIN_MAX is full.
    let mut next = Some(first.to_owned());
    let mut length = 0;
    while let Some(id) = next.take() {
        let row: Option<Option<String>> = conn.query_row("SELECT parent_id FROM tasks WHERE id = ?1", [&id], |r| r.get(0)).optional()?;
        let Some(up) = row else {
            return if length == 0 { Err(Error::invalid("parentId", "no task has this id")) } else { Ok(()) };
        };
        length += 1;
        if length >= CHAIN_MAX {
            return Err(Error::invalid("parentId", "the chain of parents is too long"));
        }
        next = up;
    }
    Ok(())
}

fn add_event(conn: &Connection, task_id: &str, kind: &str, text: &str, at: i64) -> Result<()> {
    conn.execute("INSERT INTO task_events (task_id, at, kind, text) VALUES (?1, ?2, ?3, ?4)", params![task_id, at, kind, text])?;
    Ok(())
}

pub(crate) fn insert_task(conn: &Connection, id: &str, input: NewTask) -> Result<()> {
    let title = validate::line("title", &input.title, TITLE_MAX)?;
    let detail = validate::text("detail", input.detail.as_deref().unwrap_or(""), DETAIL_MAX)?;
    let labels = validate::labels(input.labels.as_deref().unwrap_or(&[]))?;
    check_agent(conn, input.agent_id.as_deref())?;
    check_parent(conn, input.parent_id.as_deref())?;
    conn.execute(
        "INSERT INTO tasks (id, title, detail, agent_id, labels, parent_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        params![id, title, detail, input.agent_id, serde_json::to_string(&labels).unwrap_or_else(|_| "[]".into()), input.parent_id, now_ms()],
    )?;
    Ok(())
}

impl Store {
    pub fn list_tasks(&self) -> Result<Vec<Task>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(&format!("{TASK_SELECT} ORDER BY created_at, rowid"))?;
        stmt.query_map([], read_task)?.map(|r| r?).collect()
    }

    pub fn get_task(&self, id: &str) -> Result<Task> {
        validate::id("id", id)?;
        load(&self.lock(), id)
    }

    /// A new task starts in `queued`.
    pub fn create_task(&self, input: NewTask) -> Result<Task> {
        let id = new_id();
        let task = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            if let Some(labels) = &input.labels {
                let workflow = labels.iter().find_map(|l| l.strip_prefix("wf:"));
                let slot = labels.iter().find_map(|l| l.strip_prefix("review-slot:")?.parse::<i64>().ok());
                if let (Some(routine), Some(at)) = (workflow, slot) {
                    let eligible: bool = tx.query_row(
                        "SELECT EXISTS (SELECT 1 FROM routines WHERE id = ?1 AND paused = 0
                         AND updated_at <= ?2 AND agent_id = ?3 AND NOT EXISTS (
                           SELECT 1 FROM tasks t, json_each(t.labels) l
                           WHERE t.created_at >= ?2 AND l.value = 'wf:' || ?1
                         ) AND NOT EXISTS (
                           SELECT 1 FROM automation_runs WHERE routine_id = ?1 AND started_at >= ?2
                         ))",
                        params![routine, at, input.agent_id],
                        |row| row.get(0),
                    )?;
                    if !eligible || at > now_ms() {
                        return Err(Error::conflict("review_unavailable", "Review already queued or schedule changed"));
                    }
                }
            }
            insert_task(&tx, &id, input)?;
            tx.commit()?;
            load(&conn, &id)?
        };
        self.emit(vec![Change::new(Collection::Tasks, &id, ChangeKind::Created)]);
        Ok(task)
    }

    /// Change a task. A state move must be a legal owner move ([`can_move`]); it adds a `state` event.
    /// A patch with the state it already has is not a move.
    pub fn update_task(&self, id: &str, patch: TaskPatch) -> Result<Task> {
        self.patch_task(id, patch, None, None)
    }

    /// Apply a lane reported by a run or its workflow.
    pub fn move_task_from_run(&self, id: &str, lane: TaskRunLane) -> Result<Task> {
        self.move_task_from_run_since(id, lane, None)
    }

    pub fn move_task_from_run_since(&self, id: &str, lane: TaskRunLane, run_started_at: Option<i64>) -> Result<Task> {
        self.patch_task(id, TaskPatch::default(), Some((lane, run_started_at)), None)
    }

    pub fn finish_verified_task(&self, id: &str, expected: i64) -> Result<Task> {
        self.patch_task(id, TaskPatch::default(), Some((TaskRunLane::Done, None)), Some(expected))
    }

    /// Approval time follows the state transition and survives later task edits or notes.
    pub fn task_done_at(&self, id: &str) -> Result<Option<i64>> {
        validate::id("id", id)?;
        let conn = self.lock();
        let current = load(&conn, id)?;
        if current.state != TaskState::Done {
            return Ok(None);
        }
        Ok(Some(Self::latest_task_state_at(&conn, &current)?))
    }

    fn latest_task_state_at(conn: &Connection, task: &Task) -> Result<i64> {
        Ok(conn.query_row(
            "SELECT at FROM task_events WHERE task_id = ?1 AND kind = 'state' ORDER BY id DESC LIMIT 1",
            [&task.id],
            |row| row.get::<_, i64>(0),
        ).optional()?.unwrap_or(task.updated_at))
    }

    fn patch_task(&self, id: &str, patch: TaskPatch, run_lane: Option<(TaskRunLane, Option<i64>)>, verified_at: Option<i64>) -> Result<Task> {
        validate::id("id", id)?;
        let title = patch.title.as_deref().map(|v| validate::line("title", v, TITLE_MAX)).transpose()?;
        let detail = patch.detail.as_deref().map(|v| validate::text("detail", v, DETAIL_MAX)).transpose()?;
        let labels = patch.labels.as_deref().map(validate::labels).transpose()?;
        if let Some(Some(r)) = patch.rating
            && !(1..=5).contains(&r)
        {
            return Err(Error::invalid("rating", "must be 1 to 5 or null"));
        }
        let rating_note = match &patch.rating_note {
            None => None,
            Some(None) => Some(None),
            Some(Some(v)) if v.trim().is_empty() => Some(None),
            Some(Some(v)) => Some(Some(validate::text("ratingNote", v.trim(), RATING_NOTE_MAX)?)),
        };
        let now = now_ms();
        let task = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let current = load(&tx, id)?;
            if let Some(expected) = verified_at
                && (current.updated_at != expected
                    || !matches!(current.state, TaskState::Running | TaskState::NeedsYou)
                    || current.parent_id.is_some()
                    || current.plan_id.is_some()
                    || current.labels.iter().any(|label| label.starts_with("wf:")))
            {
                return Ok(current);
            }
            if let Some(expected) = &patch.claim_queued_at
                && (crate::time::iso(current.updated_at) != *expected
                    || current.state != TaskState::Queued
                    || current.agent_id.is_some()
                    || current.parent_id.is_some()
                    || current.plan_id.is_some()
                    || current.labels.iter().any(|label| label == "from-chat" || label.starts_with("wf:")))
            {
                return Err(Error::conflict("task_changed", "The task changed or is no longer available. Refresh before assigning it."));
            }
            if let Some(agent) = &patch.agent_id {
                check_agent(&tx, agent.as_deref())?;
            }
            if patch.claim_queued_at.is_some() {
                let idle: bool = tx.query_row(
                    "SELECT EXISTS (SELECT 1 FROM agents WHERE id = ?1 AND status = 'idle')",
                    [patch.agent_id.as_ref().and_then(|id| id.as_deref())],
                    |row| row.get(0),
                )?;
                if !idle {
                    return Err(Error::conflict("agent_unavailable", "Choose an available agent."));
                }
            }
            let state = run_lane.map(|(lane, _)| TaskState::from(lane)).or(patch.state).unwrap_or(current.state);
            if let Some((_, started_at)) = run_lane {
                if state == TaskState::Done && matches!(current.state, TaskState::Held | TaskState::Failed)
                    && started_at.is_some() {
                    return Ok(current);
                }
                // A second client may see the same finished run after the owner marks it done.
                // A later run may still reopen the task, including when it finishes before a client polls.
                if current.state == TaskState::Done && let Some(started_at) = started_at {
                    let done_at = Self::latest_task_state_at(&tx, &current)?;
                    if started_at <= done_at {
                        return Ok(current);
                    }
                }
                // Workflow advancement can finish an intermediate step before its review update arrives.
                let finished_workflow_step = current.state == TaskState::Done
                    && state == TaskState::NeedsYou
                    && current.labels.iter().any(|label| label.starts_with("wf:"));
                if state == current.state || finished_workflow_step {
                    return Ok(current);
                }
            }
            if state != current.state {
                if run_lane.is_none() && !can_move(current.state, state) {
                    return Err(Error::conflict(
                        "illegal_move",
                        format!("a task cannot move from {} to {}", current.state.as_str(), state.as_str()),
                    ));
                }
                add_event(&tx, id, "state", &format!("Moved from {} to {}", current.state.label(), state.label()), now)?;
            }
            tx.execute(
                "UPDATE tasks SET title = ?2, detail = ?3, agent_id = ?4, state = ?5, labels = ?6, rating = ?7, updated_at = ?8, rating_note = ?9 WHERE id = ?1",
                params![
                    id,
                    title.unwrap_or(current.title),
                    detail.unwrap_or(current.detail),
                    patch.agent_id.unwrap_or(current.agent_id),
                    state.as_str(),
                    serde_json::to_string(&labels.unwrap_or(current.labels)).unwrap_or_else(|_| "[]".into()),
                    patch.rating.unwrap_or(current.rating),
                    now,
                    rating_note.unwrap_or(current.rating_note),
                ],
            )?;
            tx.commit()?;
            load(&conn, id)?
        };
        self.emit(vec![Change::new(Collection::Tasks, id, ChangeKind::Updated)]);
        Ok(task)
    }

    pub fn delete_task(&self, id: &str) -> Result<()> {
        validate::id("id", id)?;
        let removed = self.lock().execute("DELETE FROM tasks WHERE id = ?1", [id])?;
        if removed == 0 {
            return Err(Error::NotFound { what: "task" });
        }
        self.emit(vec![Change::new(Collection::Tasks, id, ChangeKind::Deleted)]);
        Ok(())
    }

    pub fn task_detail(&self, id: &str) -> Result<TaskDetail> {
        validate::id("id", id)?;
        let conn = self.lock();
        load(&conn, id)?;
        let mut stmt = conn.prepare("SELECT id, at, kind, text FROM task_events WHERE task_id = ?1 ORDER BY id")?;
        let events = stmt
            .query_map([id], |r| Ok(TaskEvent { id: format!("ev-{}", r.get::<_, i64>(0)?), at: r.get(1)?, kind: r.get(2)?, text: r.get(3)? }))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(TaskDetail { task_id: id.to_owned(), report: None, events, checkpoints: Vec::new() })
    }

    /// Add a note from the owner to the task log.
    pub fn add_note(&self, id: &str, text: &str) -> Result<()> {
        validate::id("id", id)?;
        let note = text.trim();
        if note.is_empty() {
            return Err(Error::invalid("text", "must not be empty"));
        }
        let note = validate::text("text", note, NOTE_MAX)?;
        let now = now_ms();
        {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            load(&tx, id)?;
            add_event(&tx, id, "note", &note, now)?;
            tx.execute("UPDATE tasks SET updated_at = ?2 WHERE id = ?1", params![id, now])?;
            tx.commit()?;
        }
        self.emit(vec![Change::new(Collection::Tasks, id, ChangeKind::Updated)]);
        Ok(())
    }
}
