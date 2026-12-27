//! `/computer/*`: computer control settings, status and the audit (ADR-037). The settings and the audit are the owner's.
//! Nothing here starts a session or answers a card: the sidecar socket starts one and the native host answers cards.
//! No answer holds the socket path, the token or any typed text.
use super::{ApiError, blocking, items, json, read_json};
use crate::state::ProxyState;
use axum::{
    Router,
    body::Body,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::Response,
    routing::{get, post},
};
use orbit_store::ComputerSettingsPatch;

pub fn routes() -> Router<ProxyState> {
    Router::new()
        .route("/computer/permissions/request", post(request_permissions))
        .route("/computer/status", get(status))
        .route("/computer/settings", get(settings).patch(update_settings))
        .route("/computer/audit", get(audit))
        .route("/computer/performance", get(performance))
}

async fn status(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    state.api.require_store()?;
    Ok(json(StatusCode::OK, &state.computer.status().await))
}

async fn settings(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, |s| s.computer_settings()).await?))
}

/// Turning control off halts an open session at once.
async fn update_settings(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let patch: ComputerSettingsPatch = read_json(&headers, body).await?;
    let settings = blocking(&state, move |s| s.update_computer_settings(patch)).await?;
    if !settings.enabled {
        // NO_SESSION means nothing was open: fine. Any other failure leaves a session running, so it is logged.
        if let Err(err) = state.computer.halt(None, "disabled").await
            && err.code != "NO_SESSION"
        {
            tracing::error!(code = err.code, message = %err.message, "halt on disable failed");
        }
    }
    Ok(json(StatusCode::OK, &settings))
}

/// The newest 200 rows, newest first.
async fn audit(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, |s| s.computer_audit()).await?))
}

async fn performance(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, |s| s.computer_performance()).await?))
}

async fn request_permissions(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    state.api.require_store()?;
    match state.computer.request_screen_permissions().await {
        Ok(status) => Ok(json(StatusCode::OK, &status)),
        Err(error) => Ok(json(StatusCode::SERVICE_UNAVAILABLE, &serde_json::json!({"error":{"code":error.code,"message":error.message}}))),
    }
}
