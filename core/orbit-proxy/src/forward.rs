//! HTTP passthrough: method, path, query, headers, body and response are forwarded unchanged
//! (minus hop-by-hop headers). Bodies are streamed in both directions, never buffered.
//! `Host` is NOT rewritten. The sidecar checks that `Origin` equals `Host`, and both name the
//! proxy port as the browser sees it.
//! Logs carry the method, path and status only. The query (it can hold a ws ticket) and
//! the headers (cookies, tokens) are never logged.
use crate::{headers::{strip_foreign_session_cookies, strip_hop_by_hop}, state::ProxyState, ws};
use axum::{
    body::Body,
    extract::{Request, State},
    http::{StatusCode, Version},
    response::{IntoResponse, Response},
};
use http_body_util::Limited;

/// Largest request body the proxy accepts (attachments are the biggest case).
const MAX_REQUEST_BODY: usize = 256 * 1024 * 1024;

pub async fn handle(State(state): State<ProxyState>, req: Request) -> Response {
    if ws::is_upgrade(req.headers()) {
        return ws::handle(state, req).await;
    }
    let (parts, body) = req.into_parts();
    let path = parts.uri.path().to_owned();
    let method = parts.method.clone();
    let path_and_query = parts.uri.path_and_query().map_or("/", |p| p.as_str());
    let uri = match state.upstream.http_uri(path_and_query) {
        Ok(uri) => uri,
        Err(_) => return (StatusCode::BAD_REQUEST, "bad request target").into_response(),
    };
    let mut headers = parts.headers;
    strip_hop_by_hop(&mut headers);
    if let Some(port) = state.upstream.port() {
        strip_foreign_session_cookies(&mut headers, port);
    }
    let mut builder = hyper::Request::builder().method(method.clone()).uri(uri).version(Version::HTTP_11);
    if let Some(h) = builder.headers_mut() {
        *h = headers;
    }
    let upstream_req = match builder.body(Limited::new(body, MAX_REQUEST_BODY)) {
        Ok(r) => r,
        Err(_) => return (StatusCode::BAD_REQUEST, "bad request").into_response(),
    };
    match state.client.request(upstream_req).await {
        Ok(resp) => {
            let (mut parts, body) = resp.into_parts();
            tracing::debug!(%method, %path, status = parts.status.as_u16(), "http");
            if (path.starts_with("/api/auth/") && method != axum::http::Method::GET)
                || parts.headers.contains_key(axum::http::header::SET_COOKIE)
            {
                state.sessions.clear();
            }
            strip_hop_by_hop(&mut parts.headers);
            Response::from_parts(parts, Body::new(body))
        }
        Err(err) => {
            tracing::warn!(%path, error = %err, "sidecar request failed");
            (StatusCode::BAD_GATEWAY, "orbit-proxy: sidecar unavailable").into_response()
        }
    }
}
