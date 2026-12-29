//! Read/advance workflow state on the helper socket so the sidecar can run workflows headlessly without a window.
use super::refusal::refusal;
use super::{ComputerHub, HubError};
use orbit_store::{NewTask, Store, TaskRunLane};
use serde_json::{Value, json};

#[derive(Debug, Default)]
pub struct WorkflowCall {
    pub op: String,
    pub workflow_id: Option<String>,
    pub occurrence: Option<String>,
    pub run_id: Option<String>,
    pub checkout: Option<String>,
    pub step: Option<u32>,
    pub task_id: Option<String>,
    pub title: Option<String>,
    pub detail: Option<String>,
    pub agent_id: Option<String>,
    pub labels: Option<Vec<String>>,
    pub lane: Option<String>,
    pub note: Option<String>,
    pub at_ms: Option<i64>,
}

fn parse_lane(raw: &str) -> Result<TaskRunLane, HubError> {
    match raw {
        "running" | "working" => Ok(TaskRunLane::Running),
        "needs-you" | "waiting" => Ok(TaskRunLane::NeedsYou),
        "done" => Ok(TaskRunLane::Done),
        "failed" => Ok(TaskRunLane::Failed),
        _ => Err(HubError::new("BAD_REQUEST", "unknown task lane")),
    }
}

fn run(store: &Store, call: WorkflowCall) -> Result<Value, HubError> {
    let required = |value: Option<String>, field: &str| {
        value.ok_or_else(|| HubError::new("BAD_REQUEST", format!("workflow command needs {field}")))
    };
    match call.op.as_str() {
        "queue" => {
            let id = required(call.workflow_id, "workflow_id")?;
            let queued = store.queue_workflow_in_checkout(&id, call.occurrence.as_deref(), call.checkout.as_deref()).map_err(refusal)?;
            Ok(json!({ "ok": true, "run": queued }))
        }
        "bind_checkout" => {
            let id = required(call.run_id, "run_id")?;
            let checkout = required(call.checkout, "checkout")?;
            let bound = store.bind_workflow_checkout(&id, &checkout).map_err(refusal)?;
            Ok(json!({ "ok": true, "bound": bound }))
        }
        "ensure_step" => {
            let id = required(call.run_id, "run_id")?;
            let step = call.step.ok_or_else(|| HubError::new("BAD_REQUEST", "workflow command needs step"))?;
            let task = store.workflow_step_task(&id, step, call.detail.as_deref().unwrap_or("")).map_err(refusal)?;
            Ok(json!({ "ok": true, "task": task }))
        }
        "recall" => {
            let (values, _) = store.preferences();
            let enabled = values.get("orbit:client-settings:v1")
                .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
                .is_some_and(|settings| settings["useMemoryInRuns"].as_bool() == Some(true));
            let facts: Vec<_> = if enabled {
                store.list_memory().map_err(refusal)?.into_iter()
                    .filter(|item| item.kind == orbit_store::MemoryKind::Fact).collect()
            } else {
                Vec::new()
            };
            Ok(json!({ "ok": true, "facts": facts }))
        }
        "finish" => {
            let id = required(call.run_id, "run_id")?;
            store.finish_workflow(&id, call.note.as_deref()).map_err(refusal)?;
            Ok(json!({ "ok": true }))
        }
        "schedule_miss" => {
            let id = required(call.workflow_id, "workflow_id")?;
            let key = required(call.occurrence, "occurrence")?;
            let at = call.at_ms.ok_or_else(|| HubError::new("BAD_REQUEST", "schedule command needs at_ms"))?;
            let reason = match call.note.as_deref() {
                Some("window_expired") => "The owning machine did not pick up this occurrence within the five-minute window.",
                Some("previous_active") => "A previous run of this automation was still active.",
                Some("project_missing") => "The configured project or checkout is unavailable on the owning machine.",
                Some("steps_missing") => "Assign an agent to every step before this automation can run.",
                Some("superseded") => "A more recent occurrence was selected when the owning machine caught up.",
                _ => return Err(HubError::new("BAD_REQUEST", "unknown missed schedule reason")),
            };
            store.miss_workflow_schedule(&id, &key, at, reason).map_err(refusal)?;
            Ok(json!({ "ok": true }))
        }
        "schedule_checked" => {
            let id = required(call.workflow_id, "workflow_id")?;
            let schedule = required(call.occurrence, "schedule")?;
            let at = call.at_ms.ok_or_else(|| HubError::new("BAD_REQUEST", "schedule command needs at_ms"))?;
            store.advance_workflow_schedule(&id, &schedule, at).map_err(refusal)?;
            Ok(json!({ "ok": true }))
        }
        "inbox_task" | "finish_verified" => {
            let id = required(call.task_id, "task_id")?;
            let task = if call.op == "finish_verified" {
                let expected = call.at_ms.ok_or_else(|| HubError::new("BAD_REQUEST", "missing task revision"))?;
                store.finish_verified_task(&id, expected).map_err(refusal)?
            } else {
                store.get_task(&id).map_err(refusal)?
            };
            Ok(json!({
                "ok": true, "state": task.state, "agentId": task.agent_id, "at": task.updated_at,
                "title": task.title, "detail": task.detail,
                "managed": task.parent_id.is_some() || task.plan_id.is_some()
                    || task.labels.iter().any(|label| label.starts_with("wf:")),
            }))
        }
        "list" => {
            let workflows = store.list_workflows().map_err(refusal)?;
            let executions = store.open_workflow_executions(None).map_err(refusal)?;
            let tasks = executions.iter().flat_map(|run| run.task_ids.iter().flatten())
                .filter_map(|id| match store.get_task(id) {
                    Ok(task) => Some(Ok(task)),
                    Err(orbit_store::Error::NotFound { .. }) => None,
                    Err(err) => Some(Err(refusal(err))),
                }).collect::<Result<Vec<_>, _>>()?;
            let agents = if executions.is_empty() { Vec::new() } else { store.list_agents().map_err(refusal)? };
            let events = store.workflow_trigger_events().map_err(refusal)?;
            let workflows: Vec<_> = workflows.into_iter().map(|flow| json!({
                "id": flow.id, "projectId": flow.project_id, "enabled": flow.enabled, "trigger": flow.trigger,
                "scheduleCheckedAtMs": flow.schedule_checked_at,
                "stepsReady": !flow.steps.is_empty() && flow.steps.iter().all(|step| !step.agent_id.is_empty()),
            })).collect();
            Ok(json!({
                "ok": true,
                "cmd": "workflow",
                "workflows": workflows,
                "tasks": tasks,
                "agents": agents,
                "executions": executions,
                "events": events,
            }))
        }
        "create_step" => {
            let title = call.title.ok_or_else(|| HubError::new("BAD_REQUEST", "create_step needs a title"))?;
            let task = store
                .create_task(NewTask {
                    title,
                    detail: call.detail,
                    agent_id: call.agent_id,
                    labels: call.labels,
                    parent_id: None,
                })
                .map_err(refusal)?;
            Ok(json!({ "ok": true, "cmd": "workflow", "task": task }))
        }
        "task_done_at" => {
            let task_id = required(call.task_id, "task_id")?;
            let approved_at = store.task_done_at(&task_id).map_err(refusal)?;
            Ok(json!({ "ok": true, "approvedAtMs": approved_at }))
        }
        "move_task" => {
            let task_id = call.task_id.ok_or_else(|| HubError::new("BAD_REQUEST", "move_task needs a task_id"))?;
            let lane_str = call.lane.ok_or_else(|| HubError::new("BAD_REQUEST", "move_task needs a lane"))?;
            let state = parse_lane(&lane_str)?;
            let task = store
                .move_task_from_run(&task_id, state)
                .map_err(refusal)?;
            if let Some(note) = call.note.filter(|n| !n.trim().is_empty()) {
                let _ = store.add_note(&task_id, &note);
            }
            Ok(json!({ "ok": true, "cmd": "workflow", "task": task }))
        }
        _ => Err(HubError::new("BAD_REQUEST", "op must be list, create_step, or move_task")),
    }
}

impl ComputerHub {
    /// Handle a `workflow` socket command (`list`, `create_step`, `move_task`).
    pub async fn workflow_command(&self, call: WorkflowCall) -> Result<Value, HubError> {
        let store = self
            .store()
            .ok_or_else(|| HubError::new("STORE_UNAVAILABLE", "the Orbit data file is not open"))?;
        match tokio::task::spawn_blocking(move || run(&store, call)).await {
            Ok(result) => result,
            Err(err) => {
                tracing::error!(error = %err, "a workflow command stopped");
                Err(HubError::new("INTERNAL", "a workflow command stopped"))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use orbit_store::{NewAgent, NewWorkflow, Trigger};
    use std::sync::Arc;

    #[test]
    fn verified_completion_requires_a_current_standalone_task() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
        let task = store.create_task(NewTask {
            title: "Local check".into(), detail: None, agent_id: None, labels: None, parent_id: None,
        }).unwrap();
        let command = |op: &str, at_ms| run(&store, WorkflowCall {
            op: op.into(), task_id: Some(task.id.clone()), at_ms, ..Default::default()
        }).unwrap();
        let queued = command("inbox_task", None);
        assert_eq!(command("finish_verified", queued["at"].as_i64())["state"], "queued");
        let active = store.move_task_from_run(&task.id, TaskRunLane::Running).unwrap();
        assert_eq!(command("finish_verified", Some(active.updated_at - 1))["state"], "running");
        let held = store.move_task_from_run(&task.id, TaskRunLane::Held).unwrap();
        assert_eq!(command("finish_verified", Some(held.updated_at))["state"], "held");
        let waiting = store.move_task_from_run(&task.id, TaskRunLane::NeedsYou).unwrap();
        assert_eq!(command("finish_verified", Some(waiting.updated_at))["state"], "done");
    }

    #[test]
    fn workflow_socket_lists_and_creates_and_moves_step_tasks() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
        let agent = store
            .create_agent(NewAgent {
                name: "Scout".to_owned(),
                role: "Researcher".to_owned(),
                reports_to: None,
                soul: None,
                tier: None,
                department: None,
                max_runs: None,
            })
            .unwrap();
        let wf = store
            .create_workflow(NewWorkflow {
                name: "Nightly".to_owned(),
                trigger: Trigger::Schedule { every: "Every day at 09:00".to_owned() },
                project_id: Some("proj-1".to_owned()),
                steps: None,
                layout: None,
            })
            .unwrap();
        assert_eq!(wf.project_id.as_deref(), Some("proj-1"));

        let listed = run(&store, WorkflowCall { op: "list".to_owned(), ..Default::default() }).unwrap();
        assert_eq!(listed["workflows"].as_array().unwrap().len(), 1);
        assert_eq!(listed["workflows"][0]["projectId"], "proj-1");

        let created = run(
            &store,
            WorkflowCall {
                op: "create_step".to_owned(),
                title: Some("Nightly: step 1 of 1".to_owned()),
                detail: Some("Run check".to_owned()),
                agent_id: Some(agent.id.clone()),
                labels: Some(vec![format!("wf:{}", wf.id), "wfrun:abc".to_owned(), "wfstep:1".to_owned()]),
                ..Default::default()
            },
        )
        .unwrap();
        let task_id = created["task"]["id"].as_str().unwrap().to_owned();
        let approval = || run(&store, WorkflowCall {
            op: "task_done_at".to_owned(),
            task_id: Some(task_id.clone()),
            ..Default::default()
        }).unwrap()["approvedAtMs"].clone();
        assert!(approval().is_null());

        let moved = run(
            &store,
            WorkflowCall {
                op: "move_task".to_owned(),
                task_id: Some(task_id.clone()),
                lane: Some("done".to_owned()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(moved["task"]["state"], "done");
        let done_at = approval();
        assert!(done_at.is_number());
        store.add_note(&task_id, "Approved and ready to publish").unwrap();
        assert_eq!(approval(), done_at);
    }
}
