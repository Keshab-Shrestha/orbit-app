//! Durable workflow claims and step task identities. The sidecar advances the graph.
use crate::{Change, ChangeKind, Collection, Error, NewTask, Result, RunResult, Step, Store, Task, Trigger, new_id, time::now_ms, validate};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowExecution {
    pub id: String,
    pub workflow_id: String,
    pub name: String,
    pub project_id: String,
    pub checkout: Option<String>,
    pub steps: Vec<Step>,
    #[serde(serialize_with = "crate::agents::ser_iso")]
    pub started_at: i64,
    pub cancelled_steps: Vec<usize>,
    pub paused: bool,
    pub revision: i64,
    pub task_ids: Vec<Option<String>>,
}

impl WorkflowExecution {
    /// Zero-based indices. The preview and transactional write share the frozen execution graph.
    pub fn cancellation_plan(&self, branch: Option<usize>) -> Option<Vec<usize>> {
        let mut skip = self.cancelled_steps.clone();
        let previous = skip.len();
        for (i,task) in self.task_ids.iter().enumerate() {
            if task.is_none() && !skip.contains(&i) && branch.is_none_or(|target| target == i) { skip.push(i); }
        }
        if previous == skip.len() { return None; }
        loop {
            let size = skip.len();
            for (i,step) in self.steps.iter().enumerate() {
                if skip.contains(&i) { continue; }
                let blocked = match &step.depends_on {
                    Some(deps) => skip.iter().any(|&n| self.steps.get(n).is_some_and(|p| deps.contains(&p.id))),
                    None => i > 0 && skip.contains(&(i-1)),
                };
                if blocked {
                    if self.task_ids[i].is_some() { return None; }
                    skip.push(i);
                }
            }
            if size == skip.len() { break; }
        }
        Some(skip)
    }
}

fn executions(conn: &Connection, workflow_id: Option<&str>) -> Result<Vec<WorkflowExecution>> {
    let mut stmt = conn.prepare(
        "SELECT id, workflow_id, name, project_id, checkout, steps, started_at, paused, revision, cancelled_steps
         FROM workflow_executions WHERE finished_at IS NULL AND (?1 IS NULL OR workflow_id = ?1)
         ORDER BY started_at, rowid",
    )?;
    let rows = stmt.query_map([workflow_id], |row| Ok((
        row.get::<_, String>(0)?, row.get(1)?, row.get(2)?, row.get(3)?,
        row.get(4)?, row.get::<_, String>(5)?, row.get(6)?, row.get(7)?, row.get(8)?, row.get::<_,String>(9)?,
    )))?;
    rows.map(|row| {
        let (id, workflow_id, name, project_id, checkout, encoded, started_at, paused, revision, cancelled) = row?;
        let cancelled_steps = serde_json::from_str(&cancelled).map_err(|_| Error::Corrupt("invalid cancelled steps".into()))?;
        let steps: Vec<Step> = serde_json::from_str(&encoded).map_err(|_| Error::Corrupt("invalid workflow snapshot".into()))?;
        let mut task_ids = vec![None; steps.len()];
        let mut tasks = conn.prepare("SELECT step, task_id FROM workflow_execution_tasks WHERE execution_id = ?1")?;
        for task in tasks.query_map([&id], |r| Ok((r.get::<_, u32>(0)?, r.get::<_, String>(1)?)))? {
            let (step, task_id) = task?;
            let slot = task_ids.get_mut(step as usize).ok_or_else(|| Error::Corrupt("invalid workflow task position".into()))?;
            *slot = Some(task_id);
        }
        Ok(WorkflowExecution { id, workflow_id, name, project_id, checkout, steps, started_at, task_ids, paused, revision, cancelled_steps })
    }).collect()
}

impl Store {
    /// Reserve a skipped occurrence without creating an execution that a worker can pick up.
    pub fn miss_workflow_schedule(&self, id: &str, key: &str, at: i64, reason: &str) -> Result<()> {
        validate::id("id", id)?;
        let run_id = new_id();
        let now = now_ms();
        let changed = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let flow = crate::workflows::load(&tx, id)?;
            let Trigger::Schedule { every } = &flow.trigger else { return Ok(()); };
            if !flow.enabled || key != format!("schedule:{every}:{at}") || at > now ||
                flow.schedule_checked_at.is_some_and(|watermark| at <= watermark) {
                return Ok(());
            }
            let changed = tx.execute(
                "INSERT INTO workflow_executions
                    (id, workflow_id, occurrence, name, project_id, steps, started_at, finished_at, error)
                 VALUES (?1, ?2, ?3, ?4, ?5, '[]', ?6, ?7, ?8) ON CONFLICT DO NOTHING",
                params![run_id, id, key, flow.name, flow.project_id.unwrap_or_default(), at, now, reason],
            )?;
            if changed > 0 {
                tx.execute(
                    "INSERT INTO automation_runs (id, workflow_id, started_at, duration_ms, result) VALUES (?1, ?2, ?3, 0, 'skipped')",
                    params![run_id, id, at],
                )?;
                tx.execute(
                    "DELETE FROM automation_runs WHERE workflow_id = ?1 AND id NOT IN
                     (SELECT id FROM automation_runs WHERE workflow_id = ?1 ORDER BY started_at DESC, rowid DESC LIMIT 200)",
                    [id],
                )?;
            }
            tx.commit()?;
            changed
        };
        if changed > 0 { self.emit(vec![Change::new(Collection::Workflows, id, ChangeKind::Updated)]); }
        Ok(())
    }

    pub fn advance_workflow_schedule(&self, id: &str, schedule: &str, at: i64) -> Result<()> {
        validate::id("id", id)?;
        self.lock().execute(
            "UPDATE workflows SET schedule_checked_at = ?3
             WHERE id = ?1 AND enabled = 1 AND trigger_kind = 'schedule' AND trigger_value = ?2
               AND (schedule_checked_at IS NULL OR schedule_checked_at < ?3)",
            params![id, schedule, at.min(now_ms())],
        )?;
        Ok(())
    }

    /// Cancel only unclaimed steps. Already claimed work retains its owner and receipts.
    pub fn cancel_pending_steps(&self, workflow: &str, id: &str, revision: i64, branch: Option<usize>) -> Result<bool> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let Some(run) = executions(&tx, Some(workflow))?.into_iter().find(|r| r.id == id && r.revision == revision)
            else { return Ok(false) };
        let Some(skip) = run.cancellation_plan(branch) else { return Ok(false) };
        let drain = run.task_ids.iter().enumerate().all(|(i,task)| task.is_some() || skip.contains(&i));
        let value = serde_json::to_string(&skip).map_err(|_| Error::Corrupt("cannot encode cancelled steps".into()))?;
        tx.execute("UPDATE workflow_executions SET cancelled_steps=?1, revision=revision+1, paused=?2 WHERE id=?3",
            params![value,run.paused && !drain,id])?;
        // With no claimed work there is nothing for the scheduler to drain.
        if drain && run.task_ids.iter().all(Option::is_none) {
            record_finish(&tx, id, workflow, run.started_at, None, true)?;
        }
        tx.commit()?;
        drop(conn);
        self.emit(vec![Change::new(Collection::Workflows, workflow, ChangeKind::Updated)]);
        Ok(true)
    }

    pub fn set_execution_paused(&self, workflow: &str, id: &str, revision: i64, paused: bool) -> Result<bool> {
        let changed = self.lock().execute(
            "UPDATE workflow_executions SET paused=?1, revision=revision+1
             WHERE id=?2 AND workflow_id=?3 AND revision=?4 AND paused<>?1 AND finished_at IS NULL",
            params![paused, id, workflow, revision],
        )?;
        if changed > 0 { self.emit(vec![Change::new(Collection::Workflows, workflow, ChangeKind::Updated)]); }
        Ok(changed == 1)
    }

    pub fn open_workflow_executions(&self, workflow_id: Option<&str>) -> Result<Vec<WorkflowExecution>> {
        executions(&self.lock(), workflow_id)
    }

    /// A repeated timer/event occurrence cannot claim another run, even after completion or restart.
    pub fn queue_workflow(&self, id: &str, occurrence: Option<&str>) -> Result<Option<WorkflowExecution>> {
        self.queue_workflow_in_checkout(id, occurrence, None)
    }

    pub fn queue_workflow_in_checkout(&self, id: &str, occurrence: Option<&str>, checkout: Option<&str>) -> Result<Option<WorkflowExecution>> {
        validate::id("id", id)?;
        let queued = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let flow = crate::workflows::load(&tx, id)?;
            if occurrence.is_some() && !flow.enabled {
                return Ok(None);
            }
            if let Some(key) = occurrence {
                let matches = match &flow.trigger {
                    Trigger::Schedule { every } => key.rsplit_once(':').is_some_and(|(schedule, slot)| {
                        schedule == format!("schedule:{every}") && slot.parse::<i64>().is_ok()
                    }),
                    Trigger::Event { name } => key.starts_with(&format!("event:{name}:")),
                    Trigger::Manual {} => false,
                };
                if !matches { return Ok(None); }
            }
            let project_id = flow.project_id.ok_or_else(|| Error::invalid("projectId", "Choose a project for this workflow before running it."))?;
            if flow.steps.is_empty() || flow.steps.iter().any(|step| step.agent_id.is_empty()) {
                return Err(Error::invalid("steps", "Give every workflow step an agent before running it."));
            }
            let encoded = serde_json::to_string(&flow.steps).map_err(|_| Error::Corrupt("workflow snapshot could not be saved".into()))?;
            let inserted = tx.execute(
                "INSERT INTO workflow_executions (id, workflow_id, occurrence, name, project_id, steps, started_at, checkout)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT DO NOTHING",
                params![new_id(), id, occurrence, flow.name, project_id, encoded, now_ms(), checkout],
            )?;
            if inserted == 0 {
                if occurrence.is_some() { return Ok(None); }
                return Err(Error::conflict("workflow_active", "This workflow already has an open run."));
            }
            let run = executions(&tx, Some(id))?.pop();
            tx.commit()?;
            run
        };
        if queued.is_some() { self.emit(vec![Change::new(Collection::Workflows, id, ChangeKind::Updated)]); }
        Ok(queued)
    }

    /// Recent Board transitions can trigger workflows even when there is no window.
    pub fn workflow_trigger_events(&self) -> Result<Vec<(String, String, i64)>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(
            "SELECT name, event_key, at FROM (
                 SELECT 'task.created' AS name, t.id AS event_key, t.created_at AS at, t.labels FROM tasks t
                 UNION ALL
                 SELECT CASE WHEN e.text LIKE '% to Done' THEN 'task.done' ELSE 'task.failed' END, CAST(e.id AS TEXT), e.at, t.labels
                 FROM task_events e JOIN tasks t ON t.id = e.task_id
                 WHERE e.kind = 'state' AND (e.text LIKE '% to Done' OR e.text LIKE '% to Failed')
             ) WHERE at >= ?1 AND NOT EXISTS (SELECT 1 FROM json_each(labels) WHERE value LIKE 'wf:%')
             ORDER BY at DESC LIMIT 200",
        )?;
        Ok(stmt.query_map([now_ms() - 300_000], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?)
    }

    pub fn bind_workflow_checkout(&self, run_id: &str, checkout: &str) -> Result<bool> {
        let conn = self.lock();
        let changed = conn.execute(
            "UPDATE workflow_executions SET checkout = ?2 WHERE id = ?1 AND finished_at IS NULL
             AND (checkout IS NULL OR checkout = ?2)",
            params![run_id, checkout],
        )?;
        Ok(changed == 1)
    }

    pub fn workflow_step_task(&self, run_id: &str, step: u32, detail: &str) -> Result<Task> {
        let (task, created, owner) = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let existing: Option<String> = tx.query_row(
                "SELECT task_id FROM workflow_execution_tasks WHERE execution_id = ?1 AND step = ?2",
                params![run_id, step], |row| row.get(0),
            ).optional()?;
            if let Some(id) = existing { return crate::tasks::load(&tx, &id); }
            let (workflow_id, name, encoded): (String, String, String) = tx.query_row(
                "SELECT workflow_id, name, steps FROM workflow_executions WHERE id = ?1 AND finished_at IS NULL AND paused=0 AND checkout IS NOT NULL
                 AND NOT EXISTS (SELECT 1 FROM json_each(cancelled_steps) WHERE value=?2)",
                params![run_id,step], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            ).optional()?.ok_or(Error::NotFound { what: "active bound workflow run" })?;
            let steps: Vec<Step> = serde_json::from_str(&encoded).map_err(|_| Error::Corrupt("invalid workflow snapshot".into()))?;
            let definition = steps.get(step as usize).ok_or_else(|| Error::invalid("step", "no such step in this run"))?;
            let id = new_id();
            let suffix = format!(": step {} of {}", step + 1, steps.len());
            let name: String = name.chars().take(validate::TITLE_MAX - suffix.len()).collect();
            crate::tasks::insert_task(&tx, &id, NewTask {
                title: format!("{name}{suffix}"),
                detail: Some(detail.chars().take(validate::DETAIL_MAX).collect()),
                agent_id: Some(definition.agent_id.clone()),
                labels: Some(vec![format!("wf:{workflow_id}"), format!("wfrun:{}", run_id.replace('-', "")), format!("wfstep:{}", step + 1)]),
                parent_id: None,
            })?;
            tx.execute("UPDATE workflow_executions SET revision=revision+1 WHERE id=?1",[run_id])?;
            tx.execute("INSERT INTO workflow_execution_tasks VALUES (?1, ?2, ?3)", params![run_id, step, id])?;
            tx.commit()?;
            (crate::tasks::load(&conn, &id)?, id, workflow_id)
        };
        self.emit(vec![Change::new(Collection::Tasks, &created, ChangeKind::Created), Change::new(Collection::Workflows,&owner,ChangeKind::Updated)]);
        Ok(task)
    }

    pub fn finish_workflow(&self, run_id: &str, error: Option<&str>) -> Result<()> {
        let (workflow_id, started, skipped): (String, i64, bool);
        {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let row = tx.query_row(
                "SELECT workflow_id, started_at, json_array_length(cancelled_steps)>0 FROM workflow_executions WHERE id = ?1 AND finished_at IS NULL",
                [run_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            ).optional()?;
            let Some(row) = row else { return Ok(()); };
            (workflow_id, started, skipped) = row;
            record_finish(&tx, run_id, &workflow_id, started, error, skipped)?;
            if error.is_some() && !skipped {
                let disabled = tx.execute(
                    "UPDATE workflows SET enabled=0, updated_at=?2 WHERE id=?1 AND enabled=1
                       AND trigger_kind IN ('schedule','event') AND 3=(
                         SELECT count(*) FROM (
                           SELECT e.*, a.result FROM workflow_executions e
                           JOIN automation_runs a ON a.id=e.id
                           WHERE e.workflow_id=?1 AND e.finished_at IS NOT NULL
                           ORDER BY e.started_at DESC, e.rowid DESC LIMIT 3
                         ) recent WHERE recent.result='failed' AND recent.occurrence IS NOT NULL
                           AND json_array_length(recent.cancelled_steps)=0
                           AND recent.project_id=workflows.project_id AND recent.started_at>=workflows.updated_at
                           AND recent.steps=(SELECT steps FROM workflow_executions WHERE id=?3)
                       )", params![workflow_id,now_ms(),run_id],
                )?;
                if disabled == 1 {
                    tx.execute("UPDATE workflow_executions SET error=error || ' Automatic starts paused after three failures. Review the steps before enabling again.' WHERE id=?1", [run_id])?;
                }
            }
            tx.commit()?;
        }
        self.emit(vec![Change::new(Collection::Workflows, &workflow_id, ChangeKind::Updated)]);
        Ok(())
    }
}

fn record_finish(tx: &Connection, run_id: &str, workflow_id: &str, started: i64, error: Option<&str>, skipped: bool) -> Result<()> {
    let now = now_ms();
    let result = if error.is_some() { RunResult::Failed }
        else if skipped { RunResult::Skipped } else { RunResult::Ok };
    tx.execute(
        "UPDATE workflow_executions SET finished_at = ?2, error = ?3 WHERE id = ?1",
        params![run_id, now, error],
    )?;
    tx.execute(
        "INSERT INTO automation_runs (id, workflow_id, started_at, duration_ms, result) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![run_id, workflow_id, started, now.saturating_sub(started).max(0), result.as_str()],
    )?;
    tx.execute(
        "DELETE FROM workflow_executions WHERE workflow_id = ?1 AND finished_at < ?2
         AND id NOT IN (SELECT id FROM automation_runs WHERE workflow_id = ?1 ORDER BY started_at DESC, rowid DESC LIMIT 200)",
        params![workflow_id, now - 86_400_000],
    )?;
    tx.execute(
        "DELETE FROM automation_runs WHERE workflow_id = ?1 AND id NOT IN
         (SELECT id FROM automation_runs WHERE workflow_id = ?1 ORDER BY started_at DESC, rowid DESC LIMIT 200)",
        [&workflow_id],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{NewAgent, NewWorkflow, WorkflowPatch};
    use std::sync::Arc;

    #[test]
    fn repeated_automatic_failures_pause_the_trigger_and_keep_the_run_version() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
        let agent = store.create_agent(NewAgent {
            name: "Scout".into(), role: "Reads".into(), reports_to: None,
            soul: None, tier: None, department: None, max_runs: None,
        }).unwrap();
        let flow = store.create_workflow(NewWorkflow {
            name: "Check".into(), project_id: Some("one".into()), layout: None,
            trigger: Trigger::Schedule { every: "Every minute".into() },
            steps: Some(vec![Step {id:"a".into(), agent_id: agent.id, prompt:"Inspect".into(), depends_on: None}]),
        }).unwrap();
        for index in 0..6 {
            let key = format!("schedule:Every minute:{index}");
            let run = store.queue_workflow_in_checkout(&flow.id, Some(&key), Some("/fixture")).unwrap().unwrap();
            let task = store.workflow_step_task(&run.id, 0, "Inspect").unwrap();
            store.finish_workflow(&run.id, (index != 2).then_some("Failed")).unwrap();
            assert_eq!(store.get_workflow(&flow.id).unwrap().enabled, index != 5);
            let history = store.workflow_history(&flow.id).unwrap();
            assert_eq!(history[0].step_tasks, vec![Some(task.id)]);
            assert_eq!(history[0].executed_steps.as_ref(), Some(&flow.steps));
        }
        assert!(store.queue_workflow(&flow.id,Some("schedule:Every minute:7")).unwrap().is_none());
        assert!(store.queue_workflow(&flow.id,None).unwrap().is_some());
        store.update_workflow(&flow.id, WorkflowPatch {project_id:Some(Some("two".into())),..Default::default()}).unwrap();
        assert!(store.workflow_history(&flow.id).unwrap()[0].executed_steps.is_none());
    }

    #[test]
    fn missed_schedule_is_a_finished_history_item_and_never_opens_an_execution() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
        let flow = store.create_workflow(NewWorkflow {
            name: "Offline fixture".into(), project_id: Some("project".into()),
            trigger: Trigger::Schedule { every: "Every minute".into() }, steps: None, layout: None,
        }).unwrap();
        let at = now_ms() - 10 * 60_000;
        store.lock().execute("UPDATE workflows SET schedule_checked_at = ?2 WHERE id = ?1", params![flow.id, at - 1]).unwrap();
        let occurrence = format!("schedule:Every minute:{at}");
        for _ in 0..2 {
            store.miss_workflow_schedule(&flow.id, &occurrence, at, "Owning runner was unavailable").unwrap();
        }
        store.advance_workflow_schedule(&flow.id, "Every minute", now_ms()).unwrap();
        let history = store.workflow_history(&flow.id).unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].result, RunResult::Skipped);
        assert_eq!(history[0].error.as_deref(), Some("Owning runner was unavailable"));
        assert!(store.open_workflow_executions(Some(&flow.id)).unwrap().is_empty());
    }

    #[test]
    fn workflow_claim_checkout_and_step_survive_reopening_the_store() {
        let dir = tempfile::tempdir().unwrap();
        let open = || Store::open(dir.path(), Arc::new(|_| {})).unwrap();
        let store = open();
        let agent = store.create_agent(NewAgent {
            name: "Scout".into(), role: "Checks the checkout".into(), reports_to: None,
            soul: None, tier: None, department: None, max_runs: None,
        }).unwrap();
        let schedule = "Every minute";
        let flow = store.create_workflow(NewWorkflow {
            name: "Original".into(), project_id: Some("configured".into()), layout: None,
            trigger: Trigger::Schedule { every: schedule.into() },
            steps: Some(vec![Step {
                id: "first".into(), agent_id: agent.id, prompt: "Read".into(), depends_on: None,
            }]),
        }).unwrap();
        let occurrence = format!("schedule:{schedule}:60000");
        let run = store.queue_workflow(&flow.id, Some(&occurrence)).unwrap().unwrap();
        assert!(store.queue_workflow(&flow.id, Some(&occurrence)).unwrap().is_none());
        assert!(store.queue_workflow(&flow.id, None).is_err());
        assert!(store.bind_workflow_checkout(&run.id, "/configured/checkout").unwrap());
        let task = store.workflow_step_task(&run.id, 0, "Original detail").unwrap();

        store.update_workflow(&flow.id, WorkflowPatch { project_id: Some(Some("changed".into())), ..Default::default() }).unwrap();
        drop(store);

        let store = open();
        let saved = store.open_workflow_executions(None).unwrap().pop().unwrap();
        assert_eq!(saved.project_id, "configured");
        assert_eq!(saved.checkout.as_deref(), Some("/configured/checkout"));
        assert!(!store.bind_workflow_checkout(&run.id, "/another/checkout").unwrap());
        assert_eq!(store.workflow_step_task(&run.id, 0, "Different").unwrap(), task);

        store.finish_workflow(&run.id, None).unwrap();
        store.finish_workflow(&run.id, None).unwrap();
        assert!(store.queue_workflow(&flow.id, Some(&occurrence)).unwrap().is_none());
        let history = store.workflow_history(&flow.id).unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].task_id.as_deref(), Some(task.id.as_str()));
    }
}
