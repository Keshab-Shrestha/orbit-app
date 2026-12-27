//! `/memory/*`: kept facts, episodes and notes, and the suggestions. See core/API.md.
//! No handler logs a body or a stored text.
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
use orbit_store::{MemoryKind, NewMemoryItem, SuggestionSource};
use serde::Deserialize;

pub fn routes() -> Router<ProxyState> {
    Router::new()
        .route("/memory/items", get(list).post(create))
        .route("/memory/items/{id}", axum::routing::patch(edit).delete(forget))
        .route("/memory/clear", post(clear))
        .route("/memory/chats", post(keep_chat))
        .route("/memory/status", get(status))
        .route("/memory/suggestions", get(suggestions).post(propose))
        .route("/memory/suggestions/{id}/accept", post(accept))
        .route("/memory/suggestions/{id}/deny", post(deny))
        .route("/memory/suggestions/{id}/undo", post(undo))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TextBody {
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ClearBody {
    kind: Option<MemoryKind>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChatBody {
    title: String,
}

async fn list(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, |s| s.list_memory()).await?))
}

async fn create(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: NewMemoryItem = read_json(&headers, body).await?;
    Ok(json(StatusCode::CREATED, &blocking(&state, move |s| s.add_memory(input)).await?))
}

async fn edit(State(state): State<ProxyState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: TextBody = read_json(&headers, body).await?;
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.edit_memory(&id, &input.text)).await?))
}

async fn forget(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    blocking(&state, move |s| s.forget_memory(&id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn clear(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: ClearBody = read_json(&headers, body).await?;
    blocking(&state, move |s| s.clear_memory(input.kind)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn keep_chat(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: ChatBody = read_json(&headers, body).await?;
    Ok(json(StatusCode::CREATED, &blocking(&state, move |s| s.keep_chat(&input.title)).await?))
}

async fn status(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, |s| s.memory_status()).await?))
}

async fn suggestions(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, |s| s.list_suggestions()).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SuggestionBody {
    text: String,
    source_ref: SuggestionSource,
}

async fn propose(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: SuggestionBody = read_json(&headers, body).await?;
    let row = blocking(&state, move |s| s.suggest_fact(&input.text, "From a chat", Some(input.source_ref))).await?;
    Ok(json(StatusCode::CREATED, &row))
}

async fn accept(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.accept_suggestion(&id)).await?))
}

async fn deny(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    blocking(&state, move |s| s.deny_suggestion(&id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn undo(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    blocking(&state, move |s| s.undo_suggestion(&id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
