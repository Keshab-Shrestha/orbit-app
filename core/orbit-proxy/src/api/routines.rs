use super::{ApiError, blocking, items, json, read_json};
use crate::state::ProxyState;
use axum::{
    Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
};
use orbit_store::{NewRoutine, RoutinePatch};

pub fn routes() -> Router<ProxyState> {
    Router::new().route("/routines", get(list).post(create)).route("/routines/{id}", get(one).patch(update).delete(remove))
}

async fn list(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, |s| s.list_routines()).await?))
}

async fn one(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.get_routine(&id)).await?))
}

async fn create(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: NewRoutine = read_json(&headers, body).await?;
    Ok(json(StatusCode::CREATED, &blocking(&state, move |s| s.create_routine(input)).await?))
}

async fn update(State(state): State<ProxyState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let patch: RoutinePatch = read_json(&headers, body).await?;
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.update_routine(&id, patch)).await?))
}

async fn remove(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    blocking(&state, move |s| s.delete_routine(&id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
