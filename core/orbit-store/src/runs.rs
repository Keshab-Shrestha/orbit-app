//! Run records of workflows and routines (ADR-026). A runner writes them, through [`Store::record_run`].
use crate::{
    Change, ChangeKind, Collection, Error, Result, Store,
    agents::{ser_iso, string_enum},
    new_id, validate,
};
use rusqlite::params;
use serde::{Deserialize, Serialize};

/// The runs that a list answers.
const HISTORY_LIMIT: i64 = 20;
/// The runs kept for one workflow or routine. Older ones are deleted when a new one is added.
const KEEP_PER_OWNER: i64 = 200;

string_enum!(RunResult { Ok => "ok", Failed => "failed", Skipped => "skipped" });

/// One finished run of a workflow. The newest run comes first in a history.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRecord {
    pub id: String,
    pub workflow_id: String,
    #[serde(serialize_with = "ser_iso")]
    pub started_at: i64,
    pub duration_ms: u64,
    pub result: RunResult,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub cancelled_steps: Vec<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub executed_steps: Option<Vec<crate::Step>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub step_tasks: Vec<Option<String>>,
}

/// Who a run belongs to.
#[derive(Debug, Clone, Copy)]
pub enum RunOwner<'a> {
    Workflow(&'a str),
    Routine(&'a str),
}

pub(crate) fn ser_iso_opt<S: serde::Serializer>(ms: &Option<i64>, s: S) -> std::result::Result<S::Ok, S::Error> {
    match ms {
        Some(ms) => ser_iso(ms, s),
        None => s.serialize_none(),
    }
}

impl Store {
    /// Add a finished run. For the runner of a later milestone and for tests: no route calls this.
    pub fn record_run(&self, owner: RunOwner<'_>, started_at: i64, duration_ms: u64, result: RunResult) -> Result<()> {
        let (id, collection) = match owner {
            RunOwner::Workflow(id) => (id, Collection::Workflows),
            RunOwner::Routine(id) => (id, Collection::Routines),
        };
        validate::id("id", id)?;
        let duration = i64::try_from(duration_ms).unwrap_or(i64::MAX);
        {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let run_id = new_id();
            match owner {
                RunOwner::Workflow(w) => {
                    tx.execute(
                        "INSERT INTO automation_runs (id, workflow_id, started_at, duration_ms, result) VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![run_id, w, started_at, duration, result.as_str()],
                    )?;
                    tx.execute(
                        "DELETE FROM automation_runs WHERE workflow_id = ?1 AND id NOT IN
                            (SELECT id FROM automation_runs WHERE workflow_id = ?1 ORDER BY started_at DESC, rowid DESC LIMIT ?2)",
                        params![w, KEEP_PER_OWNER],
                    )?;
                }
                RunOwner::Routine(r) => {
                    tx.execute(
                        "INSERT INTO automation_runs (id, routine_id, started_at, duration_ms, result) VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![run_id, r, started_at, duration, result.as_str()],
                    )?;
                    tx.execute(
                        "DELETE FROM automation_runs WHERE routine_id = ?1 AND id NOT IN
                            (SELECT id FROM automation_runs WHERE routine_id = ?1 ORDER BY started_at DESC, rowid DESC LIMIT ?2)",
                        params![r, KEEP_PER_OWNER],
                    )?;
                }
            }
            tx.commit()?;
        }
        self.emit(vec![Change::new(collection, id, ChangeKind::Updated)]);
        Ok(())
    }

    /// The last runs of a workflow, newest first.
    pub fn workflow_history(&self, id: &str) -> Result<Vec<RunRecord>> {
        validate::id("id", id)?;
        let conn = self.lock();
        crate::workflows::require(&conn, id)?;
        let mut stmt = conn.prepare(
            "SELECT r.id, r.started_at, r.duration_ms, r.result,
                    (SELECT task_id FROM workflow_execution_tasks WHERE execution_id = r.id ORDER BY step LIMIT 1),
                    e.error, COALESCE(e.cancelled_steps, '[]'),
                    CASE WHEN e.project_id = (SELECT project_id FROM workflows WHERE id = r.workflow_id)
                         THEN e.steps END
             FROM automation_runs r LEFT JOIN workflow_executions e ON e.id = r.id
             WHERE r.workflow_id = ?1 ORDER BY r.started_at DESC, r.rowid DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![id, HISTORY_LIMIT], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, String>(3)?, r.get(4)?, r.get(5)?, r.get::<_,String>(6)?, r.get::<_,Option<String>>(7)?))
        })?;
        rows.map(|row| {
            let (run_id, started_at, duration, result, task_id, error, cancelled, encoded) = row?;
            let executed_steps = encoded.as_deref().map(serde_json::from_str::<Vec<crate::Step>>)
                .transpose().map_err(|_| Error::Corrupt("invalid workflow snapshot".into()))?;
            let mut step_tasks = vec![None; executed_steps.as_ref().map_or(0, Vec::len)];
            if !step_tasks.is_empty() {
                let mut q = conn.prepare_cached("SELECT step, task_id FROM workflow_execution_tasks WHERE execution_id = ?1")?;
                for item in q.query_map([&run_id], |r| Ok((r.get::<_,u32>(0)?,r.get::<_,String>(1)?)))? {
                    let (index, task) = item?;
                    if let Some(slot) = step_tasks.get_mut(index as usize) {
                        *slot = Some(task);
                    }
                }
            }
            Ok(RunRecord {
                executed_steps, step_tasks,
                id: run_id,
                workflow_id: id.to_owned(),
                started_at,
                duration_ms: u64::try_from(duration).unwrap_or(0),
                result: RunResult::parse(&result)?,
                task_id,
                cancelled_steps: serde_json::from_str::<Vec<usize>>(&cancelled)
                    .map_err(|_| Error::Corrupt("invalid cancelled steps".into()))?
                    .into_iter().map(|i|i.saturating_add(1)).collect(),
                error,
            })
        })
        .collect()
    }
}
