//! The status route of the area that has no real source yet (ADR-028): the local text backup (the model gateway, M2).
//! The page reads it and shows "not connected yet". Nothing else exists for it: no data, no write, and no call pretends that one worked.
//! The workspace moved to `workspace.rs` (ADR-089).
use crate::state::ProxyState;
use axum::{Router, http::StatusCode, response::Response, routing::get};

pub fn routes() -> Router<ProxyState> {
    Router::new().route("/local-backup/status", get(unavailable))
}

async fn unavailable() -> Response {
    super::json(StatusCode::OK, &serde_json::json!({"available": false}))
}
