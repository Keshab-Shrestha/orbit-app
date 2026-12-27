//! Automatic sign-in for the app window (embedded mode only).
//!
//! The app never shows a pairing screen. The desktop shell holds a launch credential (in memory only) and asks
//! for a one-time entry URL: `/__orbit/enter?n=NONCE`. The window opens that URL. The proxy checks the nonce,
//! exchanges the credential with the sidecar for a browser session, and answers `303 /` with the session cookie.
//! The credential never leaves Rust memory and the sidecar. The nonce is random, lives 60 s and works once.
//! The proxy never logs the query of a request.
use crate::state::ProxyState;
use axum::{
    body::Body,
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use http_body_util::{BodyExt, Limited};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

pub const ENTER_PATH: &str = "/__orbit/enter";
const NONCE_TTL: Duration = Duration::from_secs(60);
const MAX_LIVE_NONCES: usize = 8;

/// 32 random bytes as hex, from the operating system.
pub fn random_hex() -> anyhow::Result<String> {
    random_hex_n::<32>()
}

/// `N` random bytes as hex, from the operating system. There is no fallback: a failure is an error.
pub fn random_hex_n<const N: usize>() -> anyhow::Result<String> {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf).map_err(|e| anyhow::anyhow!("OS randomness unavailable: {e}"))?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
}

pub struct Enter {
    credential: String,
    nonces: Mutex<Vec<(String, Instant)>>,
}

/// Desktop-only control socket shared by account sign-in and tool discovery.
pub fn plugin_channel(bootstrap: &str) -> (String, String) {
    use sha2::{Digest, Sha256};
    let derive = |label: &str| format!("{:x}", Sha256::digest(format!("orbit.plugins.{label}.{bootstrap}").as_bytes()));
    (format!("/tmp/orbit-plugins-{}", &derive("path")[..32]), derive("control"))
}

impl Enter {
    #[cfg(target_os = "macos")]
    pub(crate) fn plugin_channel(&self) -> (String, String) {
        plugin_channel(&self.credential)
    }

    pub fn new(credential: String) -> Self {
        Self { credential, nonces: Mutex::new(Vec::new()) }
    }

    /// A new one-time nonce. At most 8 live nonces: the oldest goes first.
    pub fn mint(&self) -> anyhow::Result<String> {
        let nonce = random_hex()?;
        let mut live = self.nonces.lock().unwrap_or_else(|e| e.into_inner());
        live.retain(|(_, t)| t.elapsed() < NONCE_TTL);
        if live.len() >= MAX_LIVE_NONCES {
            live.remove(0);
        }
        live.push((nonce.clone(), Instant::now()));
        Ok(nonce)
    }

    /// True once per nonce. Compares every live nonce, in constant time per nonce.
    pub fn consume(&self, nonce: &str) -> bool {
        let mut live = self.nonces.lock().unwrap_or_else(|e| e.into_inner());
        live.retain(|(_, t)| t.elapsed() < NONCE_TTL);
        let mut hit = None;
        for (i, (n, _)) in live.iter().enumerate() {
            if constant_time_eq(n.as_bytes(), nonce.as_bytes()) {
                hit = Some(i);
            }
        }
        hit.map(|i| live.remove(i)).is_some()
    }
}

fn nonce_param(uri: &Uri) -> Option<&str> {
    uri.query()?.split('&').find_map(|kv| kv.strip_prefix("n="))
}

pub(crate) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

pub async fn handle(State(state): State<ProxyState>, uri: Uri, headers: HeaderMap) -> Response {
    let Some(enter) = state.enter.clone() else { return StatusCode::NOT_FOUND.into_response() };
    let nonce_ok = nonce_param(&uri).is_some_and(|n| enter.consume(n));
    if !nonce_ok {
        return (StatusCode::FORBIDDEN, "orbit: entry link is used up or expired").into_response();
    }
    // The sidecar needs a Host (and an Origin that equals it) as the browser would send them.
    let Some(host) = headers.get(header::HOST).and_then(|h| h.to_str().ok()).map(str::to_owned) else {
        return (StatusCode::BAD_REQUEST, "no host").into_response();
    };
    let body = serde_json::json!({ "credential": enter.credential }).to_string();
    let Ok(uri) = state.upstream.http_uri("/api/auth/browser-session") else { return StatusCode::BAD_GATEWAY.into_response() };
    let req = hyper::Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::HOST, &host)
        .header(header::ORIGIN, format!("http://{host}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Limited::new(Body::from(body), 64 * 1024));
    let Ok(req) = req else { return StatusCode::BAD_GATEWAY.into_response() };
    let resp = match state.client.request(req).await {
        Ok(r) => r,
        Err(err) => {
            tracing::warn!(error = %err, "entry: sidecar unavailable");
            return (StatusCode::BAD_GATEWAY, "orbit: sidecar unavailable").into_response();
        }
    };
    let status = resp.status();
    let cookies: Vec<HeaderValue> = resp.headers().get_all(header::SET_COOKIE).iter().cloned().collect();
    let _ = resp.into_body().collect().await; // drain; the body is never logged
    if !status.is_success() || cookies.is_empty() {
        tracing::warn!(status = status.as_u16(), "entry: pairing was refused");
        return (StatusCode::BAD_GATEWAY, "orbit: automatic sign-in failed").into_response();
    }
    let mut out = Response::builder()
        .status(StatusCode::SEE_OTHER)
        .header(header::LOCATION, "/")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::REFERRER_POLICY, "no-referrer");
    for c in cookies {
        out = out.header(header::SET_COOKIE, c);
    }
    out.body(Body::empty()).unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nonce_works_once_and_unknown_fails() {
        let e = Enter::new("c".into());
        let n = e.mint().unwrap();
        assert!(!e.consume("nope"));
        assert!(e.consume(&n));
        assert!(!e.consume(&n));
    }

    #[test]
    fn only_eight_nonces_live() {
        let e = Enter::new("c".into());
        let first = e.mint().unwrap();
        let rest: Vec<_> = (0..8).map(|_| e.mint().unwrap()).collect();
        assert!(!e.consume(&first));
        assert!(e.consume(&rest[7]));
    }
}
