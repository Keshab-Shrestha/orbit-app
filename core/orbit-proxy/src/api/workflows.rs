use super::{ApiError, blocking, items, json, read_json};
use crate::state::ProxyState;
use axum::{
    Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use orbit_store::{NewWorkflow, WorkflowPatch};

/// The bundled sidecar advances workflows while the window is closed.
pub(super) fn runner_available(state: &ProxyState) -> bool {
    // Only a paired embedded stack passes the ownership pipe to its sidecar.
    state.enter.is_some()
}

pub fn routes() -> Router<ProxyState> {
    Router::new()
        .route("/workflows", get(list).post(create))
        .route("/workflows/{id}", get(one).patch(update).delete(remove))
        .route("/workflows/{id}/duplicate", post(duplicate))
        .route("/workflows/{id}/executions/{run}", post(control))
        .route("/workflows/{id}/history", get(history))
        .route("/workflows/{id}/run", post(run))
        .route("/automations/runner", get(runner))
}

async fn list(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    // A disabled trigger can still have a running or paused execution.
    let rows = blocking(&state, |s| {
        let active = s.open_workflow_executions(None)?.into_iter().map(|run| {
            let pending = run.task_ids.iter().enumerate()
                .filter(|(i,task)| task.is_none() && !run.cancelled_steps.contains(i)).count();
            (run.workflow_id, serde_json::json!({"paused":run.paused, "pending":pending}))
        }).collect::<std::collections::HashMap<_,_>>();
        Ok(s.list_workflows()?.into_iter().map(|flow| {
            let mut row = serde_json::json!(&flow);
            if let Some(summary) = active.get(&flow.id) {
                row["execution"] = summary.clone();
            }
            row
        }).collect::<Vec<_>>())
    }).await?;
    Ok(items(&rows))
}

async fn one(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.get_workflow(&id)).await?))
}

async fn create(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: NewWorkflow = read_json(&headers, body).await?;
    Ok(json(StatusCode::CREATED, &blocking(&state, move |s| s.create_workflow(input)).await?))
}

async fn update(State(state): State<ProxyState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let patch: WorkflowPatch = read_json(&headers, body).await?;
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.update_workflow(&id, patch)).await?))
}

async fn remove(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    blocking(&state, move |s| s.delete_workflow(&id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn duplicate(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::CREATED, &blocking(&state, move |s| s.duplicate_workflow(&id)).await?))
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct ExecutionControl { revision: i64, paused: Option<bool>, cancel: Option<usize> }

async fn control(State(state): State<ProxyState>, Path((id, run)): Path<(String, String)>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let command: ExecutionControl = read_json(&headers, body).await?;
    let applied = match (command.paused,command.cancel) {
        (Some(paused),None) => blocking(&state, move |s| s.set_execution_paused(&id, &run, command.revision, paused)).await?,
        (None,Some(step)) => blocking(&state, move |s| s.cancel_pending_steps(&id,&run,command.revision,step.checked_sub(1))).await?,
        _ => return Err(ApiError::new(StatusCode::BAD_REQUEST,"invalid_control","Choose a single workflow change.")),
    };
    if !applied { return Err(ApiError::new(StatusCode::CONFLICT, "execution_changed", "The run changed. Refresh before trying again.")); }
    let receipt = match command.paused {
        Some(paused) => serde_json::json!({"paused":paused}),
        None => serde_json::json!({"cancelled":true}),
    };
    Ok(json(StatusCode::OK, &receipt))
}

async fn history(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    let rows = blocking(&state, move |s| {
        let active = s.open_workflow_executions(Some(&id))?;
        let project = if active.is_empty() { None } else { s.get_workflow(&id)?.project_id };
        let finished = s.workflow_history(&id)?;
        let mut rows: Vec<_> = active.into_iter().filter(|run| !finished.iter().any(|entry| entry.id == run.id)).map(|run| serde_json::json!({
            "id": run.id,
            "workflowId": run.workflow_id,
            "startedAt": orbit_store::time::iso(run.started_at),
            "result": "active",
            "paused": run.paused,
            "executedSteps": (project.as_ref() == Some(&run.project_id) && run.steps.iter().any(|step| step.id.starts_with("pilot_") || step.prompt.lines().any(|line| {
                let line = line.trim_start().to_ascii_lowercase();
                line.starts_with("orbit checkpoint:") || line.starts_with("orbit recovery:")
            }))).then_some(&run.steps),
            "cancelledSteps": run.cancelled_steps.iter().map(|index| index+1).collect::<Vec<_>>(),
            "stepProgress": run.steps.iter().enumerate().map(|(i,step)| {
                let dependencies = match &step.depends_on {
                    Some(ids) => run.steps.iter().enumerate().filter_map(|(n,s)|ids.contains(&s.id).then_some(n+1)).collect::<Vec<_>>(),
                    None => (i>0).then_some(i).into_iter().collect(),
                };
                serde_json::json!({
                    "agentId":step.agent_id,
                    "taskId":run.task_ids.get(i).and_then(Option::as_ref),
                    "dependencies":dependencies,
                    "cancels":run.cancellation_plan(Some(i)).map(|indices| indices.into_iter()
                        .filter(|n| !run.cancelled_steps.contains(n)).map(|n|n+1).collect::<Vec<_>>())
                })
            }).collect::<Vec<_>>(),
            "pendingSteps": run.task_ids.iter().enumerate().filter_map(|(index,task)| (task.is_none() && !run.cancelled_steps.contains(&index)).then_some(index+1)).collect::<Vec<_>>(),
            "revision": run.revision,
            "durationMs": null,
            "taskId": run.task_ids.into_iter().flatten().next(),
        })).collect();
        rows.extend(finished.into_iter().map(|run| serde_json::json!(run)));
        Ok(rows)
    }).await?;
    Ok(items(&rows))
}

async fn run(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    if !runner_available(&state) {
        blocking(&state, move |s| s.get_workflow(&id).map(drop)).await?;
        return Err(ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "runner_unavailable", "This environment has no workflow sidecar."));
    }
    let run = blocking(&state, move |s| s.queue_workflow(&id, None)).await?
        .ok_or_else(|| ApiError::new(StatusCode::CONFLICT, "workflow_active", "This workflow is already queued."))?;
    Ok(json(StatusCode::ACCEPTED, &serde_json::json!({
        "workflowId": run.workflow_id,
        "startedAt": orbit_store::time::iso(run.started_at),
        "result": "active",
        "durationMs": null,
    })))
}

pub(super) fn runner_status(state: &ProxyState) -> serde_json::Value {
    if runner_available(state) {
        serde_json::json!({"available": true, "sidecar": true})
    } else {
        serde_json::json!({"available": false})
    }
}

async fn runner(State(state): State<ProxyState>) -> Response {
    json(StatusCode::OK, &runner_status(&state))
}
