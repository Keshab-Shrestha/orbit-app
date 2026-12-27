//! `/orbit/api/preferences` (ADR-164): the window's preferences, kept in `<data dir>/preferences.json`.
use super::{ApiError, blocking, items, json, read_json};
use crate::state::ProxyState;
use axum::{Router, body::Body, extract::State, http::{HeaderMap, StatusCode}, response::Response, routing::get};
use serde::Deserialize;
use std::collections::BTreeMap;

pub fn routes() -> Router<ProxyState> {
    Router::new().route("/preferences", get(read).put(write)).route("/preferences/problems", get(problems))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Patch {
    values: BTreeMap<String, Option<String>>,
}

async fn read(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    let (values, revision) = blocking(&state, |s| Ok(s.preferences())).await?;
    Ok(json(StatusCode::OK, &serde_json::json!({"values": values, "revision": revision})))
}

async fn write(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let patch: Patch = read_json(&headers, body).await?;
    let revision = blocking(&state, move |s| s.set_preferences(patch.values)).await?;
    Ok(json(StatusCode::OK, &serde_json::json!({"revision": revision})))
}

async fn problems(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    let list = blocking(&state, |s| Ok(s.preference_problems())).await?;
    Ok(items(&list.into_iter().map(|p| serde_json::json!({"problem": p})).collect::<Vec<_>>()))
}
