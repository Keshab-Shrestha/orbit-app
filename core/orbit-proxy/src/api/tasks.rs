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
use orbit_store::{NewTask, TaskPatch, TaskRunLane};
use serde::Deserialize;

pub fn routes() -> Router<ProxyState> {
    Router::new()
        .route("/tasks", get(list).post(create))
        .route("/tasks/{id}", get(one).patch(update).delete(remove))
        .route("/tasks/{id}/run-lane", post(move_from_run))
        .route("/tasks/{id}/detail", get(detail))
        .route("/tasks/{id}/notes", post(note))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoteBody {
    text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RunLaneBody {
    lane: TaskRunLane,
    run_started_at_ms: Option<i64>,
}

async fn list(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, |s| s.list_tasks()).await?))
}

async fn one(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.get_task(&id)).await?))
}

async fn create(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: NewTask = read_json(&headers, body).await?;
    Ok(json(StatusCode::CREATED, &blocking(&state, move |s| s.create_task(input)).await?))
}

async fn update(State(state): State<ProxyState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let patch: TaskPatch = read_json(&headers, body).await?;
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.update_task(&id, patch)).await?))
}

async fn move_from_run(State(state): State<ProxyState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let RunLaneBody { lane, run_started_at_ms } = read_json(&headers, body).await?;
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.move_task_from_run_since(&id, lane, run_started_at_ms)).await?))
}

async fn remove(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    blocking(&state, move |s| s.delete_task(&id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn detail(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.task_detail(&id)).await?))
}

async fn note(State(state): State<ProxyState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let note: NoteBody = read_json(&headers, body).await?;
    blocking(&state, move |s| s.add_note(&id, &note.text)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
