//! `/replies/*`: reply drafts (ADR-028). The owner lists, edits, inserts and dismisses drafts, and can clear the decided ones.
//!
//! **Insert sends nothing.** `POST /replies/{id}/insert` marks the draft inserted and answers with it, text included. The
//! page puts the text on the clipboard. Sending a message for the owner needs the owner's approval for each message: a
//! later capability. No route makes a draft. An agent saves one with the tool `reply_draft` (ADR-102, through the helper
//! socket). No handler logs a message or a draft.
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
use orbit_store::ReplyScope;
use serde::Deserialize;

/// Can drafts arrive from a channel? Yes: an agent saves them with the tool `reply_draft` (ADR-102).
const CHANNELS_AVAILABLE: bool = true;
/// Can Orbit write or rewrite a draft with a model by itself? It needs the model gateway (stage 3 of ADR-102).
const DRAFTING_AVAILABLE: bool = false;

pub fn routes() -> Router<ProxyState> {
    Router::new()
        .route("/replies", get(list))
        .route("/replies/status", get(status))
        .route("/replies/clear", post(clear))
        .route("/replies/{id}", axum::routing::patch(edit))
        .route("/replies/{id}/insert", post(insert))
        .route("/replies/{id}/dismiss", post(dismiss))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TextBody {
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ClearBody {
    scope: ReplyScope,
}

async fn status() -> Response {
    json(StatusCode::OK, &serde_json::json!({"channels": CHANNELS_AVAILABLE, "drafting": DRAFTING_AVAILABLE}))
}

async fn list(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, |s| s.list_reply_drafts()).await?))
}

async fn edit(State(state): State<ProxyState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: TextBody = read_json(&headers, body).await?;
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.edit_reply_draft(&id, &input.text)).await?))
}

async fn insert(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.insert_reply_draft(&id)).await?))
}

async fn dismiss(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.dismiss_reply_draft(&id)).await?))
}

async fn clear(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: ClearBody = read_json(&headers, body).await?;
    blocking(&state, move |s| s.clear_reply_drafts(input.scope).map(drop)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
