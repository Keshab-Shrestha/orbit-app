//! One JSON call to the sidecar's own HTTP API, as the signed-in window (ADR-027).
//! The proxy sends the window's `Host`, `Cookie` and (for a write) `Origin`, so the sidecar sees the same sign-in as for the UI.
//! It never reads the sidecar's files and never keeps the cookie. The proxy is a client of the sidecar, not a second owner of its data.
use super::ApiError;
use crate::state::ProxyState;
use axum::{
    body::Body,
    http::{HeaderMap, StatusCode, header},
};
use http_body_util::{BodyExt, Limited};
use serde_json::Value;

/// Largest answer that the proxy reads from the sidecar.
const MAX_ANSWER: usize = 4 * 1024 * 1024;

pub(super) struct Answer {
    pub status: StatusCode,
    pub body: Value,
}

fn unavailable(message: &'static str) -> ApiError {
    ApiError::new(StatusCode::BAD_GATEWAY, "sidecar_unavailable", message)
}

/// `body` is sent as JSON. The answer body is parsed as JSON (`Null` when it is empty or not JSON).
/// A 401 or 403 from the sidecar counts as "not available": the window was signed in a moment ago, so this is not the owner's mistake.
pub(super) async fn call(state: &ProxyState, headers: &HeaderMap, method: &str, path: &str, body: Option<&Value>) -> Result<Answer, ApiError> {
    let host = headers.get(header::HOST).ok_or_else(|| unavailable("no host"))?;
    let cookie = crate::headers::cookie_for_sidecar(headers, state.upstream.port()).ok_or_else(|| unavailable("no sign-in"))?;
    let uri = state.upstream.http_uri(path).map_err(|_| unavailable("bad sidecar address"))?;
    let mut builder = hyper::Request::builder().method(method).uri(uri).header(header::HOST, host).header(header::COOKIE, cookie);
    if body.is_some() {
        builder = builder.header(header::CONTENT_TYPE, "application/json").header(header::ORIGIN, format!("http://{}", host.to_str().unwrap_or_default()));
    }
    let bytes = body.map(|b| serde_json::to_vec(b).unwrap_or_default()).unwrap_or_default();
    let req = builder.body(Limited::new(Body::from(bytes), MAX_ANSWER)).map_err(|_| unavailable("bad request"))?;
    let resp = state.client.request(req).await.map_err(|err| {
        tracing::warn!(error = %err, "sidecar call failed");
        unavailable("the sidecar did not answer")
    })?;
    let status = resp.status();
    let bytes = Limited::new(resp.into_body(), MAX_ANSWER).collect().await.map_err(|_| unavailable("the sidecar answer was too large"))?.to_bytes();
    if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
        return Err(unavailable("the sidecar refused the call"));
    }
    if status.is_server_error() {
        return Err(unavailable("the sidecar failed"));
    }
    Ok(Answer { status, body: serde_json::from_slice(&bytes).unwrap_or(Value::Null) })
}
