//! `/usage/*`: token counts that Orbit saw on the sidecar WebSocket (ADR-030). Counts only, no money.
//! Nothing here reads or returns text from a chat. The ids that the store keeps are not returned at all.
use super::{ApiError, blocking, json};
use crate::state::ProxyState;
use axum::{
    Router,
    extract::State,
    http::{StatusCode, Uri},
    response::Response,
    routing::get,
};
use orbit_store::{MAX_TZ_OFFSET_MIN, UsageRange, time::{iso, now_ms}};
use serde_json::{Value, json as value};

pub fn routes() -> Router<ProxyState> {
    Router::new().route("/usage/summary", get(summary)).route("/usage/status", get(status))
}

fn bad(message: impl Into<String>) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, "invalid_query", message)
}

/// The pairs of the query string. Values here are words and numbers, so no percent decoding is needed.
fn pairs(uri: &Uri) -> impl Iterator<Item = (&str, &str)> {
    uri.query().unwrap_or_default().split('&').filter(|p| !p.is_empty()).map(|p| p.split_once('=').unwrap_or((p, "")))
}

/// `tz_offset_min`: the owner's offset from UTC in minutes (Japan is 540). Absent means 0. Outside -840..=840 is refused.
pub(super) fn tz_offset(uri: &Uri) -> Result<i64, ApiError> {
    let Some((_, text)) = pairs(uri).find(|(k, _)| *k == "tz_offset_min") else { return Ok(0) };
    text.parse::<i64>().ok().filter(|n| n.abs() <= MAX_TZ_OFFSET_MIN).ok_or_else(|| bad(format!("tz_offset_min must be a whole number from -{MAX_TZ_OFFSET_MIN} to {MAX_TZ_OFFSET_MIN}")))
}

async fn summary(State(state): State<ProxyState>, uri: Uri) -> Result<Response, ApiError> {
    if let Some((key, _)) = pairs(&uri).find(|(k, _)| !matches!(*k, "range" | "tz_offset_min")) {
        return Err(bad(format!("unknown query parameter {}", key.chars().take(40).collect::<String>())));
    }
    let range = match pairs(&uri).find(|(k, _)| *k == "range") {
        None => UsageRange::Days7,
        Some((_, text)) => UsageRange::parse(text).ok_or_else(|| bad("range must be today, 7d or 30d"))?,
    };
    let tz = tz_offset(&uri)?;
    let summary = blocking(&state, move |s| s.usage_summary(range, tz, now_ms())).await?;
    let mut body = serde_json::to_value(&summary).unwrap_or_default();
    if let Some(map) = body.as_object_mut() {
        map.insert("from".into(), Value::String(iso(summary.from)));
        map.insert("to".into(), Value::String(iso(summary.to)));
    }
    Ok(json(StatusCode::OK, &body))
}

/// `available`: the store is open, so a summary can be read. `observing`: the observer runs and counts new turns.
async fn status(State(state): State<ProxyState>) -> Response {
    let available = state.api.store().is_some();
    let body = match state.usage.as_ref().map(|u| u.status()) {
        Some(s) => value!({"available": available, "observing": s.observing, "droppedFrames": s.dropped_frames, "parseFailures": s.parse_failures, "writeFailures": s.write_failures, "since": s.since}),
        None => value!({"available": available, "observing": false, "droppedFrames": 0, "parseFailures": 0, "writeFailures": 0, "since": null}),
    };
    json(StatusCode::OK, &body)
}
