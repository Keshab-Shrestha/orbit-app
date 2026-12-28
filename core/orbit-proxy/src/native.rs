//! The same-origin bridge between the web page and the native key helper (ADR-009).
//!
//! The page opens `GET /__orbit/native` (a WebSocket upgrade) on the origin that serves the UI. The Tauri IPC stays
//! closed to this loopback page (M0b); this route is the only way the page reaches the helper.
//! - Auth: the same session cookie as the UI, checked with the sidecar (`GET /api/auth/session`). No session: 401.
//!   An `Origin` header, if sent, must be the page's own origin.
//! - One active client. A newer connection replaces the older one (the old one is closed with code 4000).
//! - With no helper attached (browser dev mode, headless smoke) the route stays open and the first frame is
//!   `{"type":"status","native":false}`. When a helper attaches later, the client gets a `native:true` status.
//! - Limits: a frame is at most 64 KB, a text at most 20000 characters, 10 inserts and 40 commands per 10 s.
//! - web -> native: `configure`, `insert`, `requestPermissions`, `permissions`, `captureChord`, `cancelCapture`, `indicate`. Messages are rebuilt from the
//!   known fields before they go to the helper. Text is never logged here.
//! - native -> web: any JSON frame the app publishes (`status`, `hold`, `inserted`, `captureReady`, `capturePressed`, `captureTap`, `captured`, `captureCancelled`, `error`).
//!   The hub does not filter them: the app side (`desktop/src-tauri/src/native.rs`) lets only these frame types through.
use crate::state::ProxyState;
use axum::{
    body::Body,
    extract::{
        State,
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use futures_util::{SinkExt, StreamExt};
use http_body_util::{BodyExt, Limited};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tokio::sync::mpsc;

pub const NATIVE_PATH: &str = "/__orbit/native";
pub const MAX_FRAME: usize = 64 * 1024;
pub const MAX_TEXT_CHARS: usize = 20_000;
const MAX_ID_CHARS: usize = 128;
const MAX_CHORD_CHARS: usize = 64;
const RATE_WINDOW: Duration = Duration::from_secs(10);
const MAX_INSERTS_PER_WINDOW: usize = 10;
const MAX_COMMANDS_PER_WINDOW: usize = 40;
const CLIENT_QUEUE: usize = 64;
const COMMAND_QUEUE: usize = 32;
/// Close code for a client that a newer connection replaced.
const CLOSE_REPLACED: u16 = 4000;
const SESSION_CACHE_TTL: Duration = Duration::from_secs(3);
const SESSION_CACHE_MAX: usize = 16;
const SESSION_CHECK_TIMEOUT: Duration = Duration::from_secs(5);

struct SessionCacheEntry {
    host: Vec<u8>,
    cookie: Vec<u8>,
    verified_at: Instant,
}

/// Short-TTL positive cache for `/api/auth/session` checks, with single-flight coalescing so
/// parallel `/orbit/api/*` page bursts check the sidecar once instead of N times.
/// Negative (`false`) and failed checks are never cached; auth writes and `Set-Cookie` clear it.
#[derive(Clone, Default)]
pub struct SessionCache {
    entries: Arc<Mutex<VecDeque<SessionCacheEntry>>>,
    flight: Arc<tokio::sync::Mutex<()>>,
}

impl SessionCache {
    pub fn new() -> Self {
        Self::default()
    }

    fn trim_expired(entries: &mut VecDeque<SessionCacheEntry>, now: Instant) {
        while entries.front().is_some_and(|e| now.duration_since(e.verified_at) >= SESSION_CACHE_TTL) {
            entries.pop_front();
        }
    }

    pub fn get(&self, host: &[u8], cookie: &[u8], now: Instant) -> bool {
        let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        Self::trim_expired(&mut entries, now);
        entries.iter().any(|e| e.host == host && e.cookie == cookie)
    }

    pub fn insert(&self, host: Vec<u8>, cookie: Vec<u8>, now: Instant) {
        let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        Self::trim_expired(&mut entries, now);
        entries.retain(|e| !(e.host == host && e.cookie == cookie));
        entries.push_back(SessionCacheEntry { host, cookie, verified_at: now });
        while entries.len() > SESSION_CACHE_MAX {
            entries.pop_front();
        }
    }

    pub fn clear(&self) {
        self.entries.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

#[derive(Default)]
struct Inner {
    /// The commands of the attached helper; `None` when no helper is attached.
    commands: Option<mpsc::Sender<Value>>,
    /// The last `status` frame with `native:true`, for a client that connects later.
    status: Option<Value>,
    client: Option<(u64, mpsc::Sender<String>)>,
    next_client: u64,
}

/// Shared between the proxy (browser side) and the desktop app (helper side). Cheap to clone.
#[derive(Clone, Default)]
pub struct NativeHub(Arc<Mutex<Inner>>);

/// Why a web message was refused: a code, and the request id when the message was an insert with one.
type Refusal = (&'static str, Option<String>);

impl NativeHub {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The app calls this when a helper is ready. It returns the stream of checked web commands.
    /// Attaching again replaces the earlier helper (a restart).
    pub fn attach(&self) -> mpsc::Receiver<Value> {
        let (tx, rx) = mpsc::channel(COMMAND_QUEUE);
        let mut inner = self.lock();
        inner.commands = Some(tx);
        inner.status = Some(json!({"type": "status", "native": true}));
        let status = inner.status.clone();
        send_to_client(&inner, status);
        rx
    }

    /// The app calls this when the helper is gone.
    pub fn detach(&self) {
        let mut inner = self.lock();
        inner.commands = None;
        inner.status = None;
        send_to_client(&inner, Some(json!({"type": "status", "native": false})));
    }

    pub fn is_attached(&self) -> bool {
        self.lock().commands.is_some()
    }

    /// Native -> web. A `status` frame with `native:true` is also kept for later clients.
    pub fn publish(&self, frame: Value) {
        let mut inner = self.lock();
        if inner.commands.is_none() {
            return; // a late event from a helper that was already detached
        }
        if frame["type"] == "status" && frame["native"] == true {
            inner.status = Some(frame.clone());
        }
        send_to_client(&inner, Some(frame));
    }

    /// Browser side: register the one active client. A client that was there before is dropped (its queue closes).
    /// The new client's first frame is the current status.
    pub fn register_client(&self) -> (u64, mpsc::Receiver<String>) {
        let (tx, rx) = mpsc::channel(CLIENT_QUEUE);
        let mut inner = self.lock();
        inner.next_client += 1;
        let id = inner.next_client;
        let status = inner.status.clone().unwrap_or_else(|| json!({"type": "status", "native": false}));
        let _ = tx.try_send(status.to_string());
        inner.client = Some((id, tx));
        (id, rx)
    }

    pub fn unregister_client(&self, id: u64) {
        let mut inner = self.lock();
        if inner.client.as_ref().is_some_and(|(c, _)| *c == id) {
            inner.client = None;
        }
    }

    /// Browser side: one text frame from the client. Checks it, limits it, and forwards it to the helper.
    pub fn client_message(&self, id: u64, text: &str, limiter: &mut Limiter) {
        let command = match parse_web_message(text) {
            Ok(c) => c,
            Err((code, req)) => return self.refuse(id, code, req),
        };
        let is_insert = command["type"] == "insert";
        let req = is_insert.then(|| command["id"].as_str().map(str::to_owned)).flatten();
        if !limiter.allow(is_insert, Instant::now()) {
            return self.refuse(id, "rate_limited", req);
        }
        let sent = {
            let inner = self.lock();
            match &inner.commands {
                None => Err("no_native"),
                Some(tx) => tx.try_send(command).map_err(|e| if matches!(e, mpsc::error::TrySendError::Full(_)) { "busy" } else { "no_native" }),
            }
        };
        if let Err(code) = sent {
            self.refuse(id, code, req);
        }
    }

    /// An error frame for one client. An insert also gets a failed `inserted` frame, so its caller can stop waiting.
    fn refuse(&self, id: u64, code: &'static str, request_id: Option<String>) {
        let inner = self.lock();
        let Some((cid, tx)) = &inner.client else { return };
        if *cid != id {
            return;
        }
        let _ = tx.try_send(json!({"type": "error", "code": code}).to_string());
        if let Some(rid) = request_id {
            let failed = json!({"type": "inserted", "id": rid, "ok": false, "method": null, "reason": code});
            let _ = tx.try_send(failed.to_string());
        }
    }
}

fn send_to_client(inner: &Inner, frame: Option<Value>) {
    if let (Some((_, tx)), Some(frame)) = (&inner.client, frame)
        && tx.try_send(frame.to_string()).is_err()
    {
        tracing::warn!("native: client queue is full, a frame was dropped");
    }
}

/// Sliding-window limits, one per connection.
#[derive(Default)]
pub struct Limiter {
    inserts: VecDeque<Instant>,
    commands: VecDeque<Instant>,
}

impl Limiter {
    pub fn allow(&mut self, is_insert: bool, now: Instant) -> bool {
        fn trim(q: &mut VecDeque<Instant>, now: Instant) {
            while q.front().is_some_and(|t| now.duration_since(*t) >= RATE_WINDOW) {
                q.pop_front();
            }
        }
        trim(&mut self.inserts, now);
        trim(&mut self.commands, now);
        if self.commands.len() >= MAX_COMMANDS_PER_WINDOW || (is_insert && self.inserts.len() >= MAX_INSERTS_PER_WINDOW) {
            return false;
        }
        self.commands.push_back(now);
        if is_insert {
            self.inserts.push_back(now);
        }
        true
    }
}

const INDICATOR_PHASES: [&str; 7] = ["hidden", "preparing", "listening", "transcribing", "copied", "unheard", "failed"];

/// Check a web message and rebuild it from the known fields.
fn parse_web_message(text: &str) -> Result<Value, Refusal> {
    if text.len() > MAX_FRAME {
        return Err(("frame_too_large", None));
    }
    let v: Value = serde_json::from_str(text).map_err(|_| ("bad_json", None))?;
    let Some(kind) = v["type"].as_str() else { return Err(("bad_message", None)) };
    match kind {
        // `captureChord` may carry `mode` (ADR-041): exactly auto, hold or tap. Anything else is dropped, not an error.
        "captureChord" => match v["mode"].as_str().filter(|m| matches!(*m, "auto" | "hold" | "tap")) {
            Some(mode) => Ok(json!({"type": kind, "mode": mode})),
            None => Ok(json!({"type": kind})),
        },
        "permissions" | "requestPermissions" | "cancelCapture" => Ok(json!({"type": kind})),
        // The on-screen dictation state: one of the fixed words, never text.
        "indicate" => match v["phase"].as_str().filter(|p| INDICATOR_PHASES.contains(p)) {
            Some(phase) => Ok(json!({"type": kind, "phase": phase})),
            None => Err(("bad_message", None)),
        },
        "configure" => {
            let chord = |key: &str| match &v[key] {
                Value::Null => Ok(None),
                Value::String(s) if s.chars().count() <= MAX_CHORD_CHARS => Ok(Some(s.clone())),
                _ => Err(("bad_message", None)),
            };
            let (dictate, talk) = (chord("dictate")?, chord("talk")?);
            let Some(enabled) = v["enabled"].as_bool() else { return Err(("bad_message", None)) };
            let mut out = json!({"type": "configure", "enabled": enabled});
            if let Some(d) = dictate {
                out["dictate"] = d.into();
            }
            if let Some(t) = talk {
                out["talk"] = t.into();
            }
            Ok(out)
        }
        "insert" => {
            let id = v["id"].as_str().filter(|s| !s.is_empty() && s.chars().count() <= MAX_ID_CHARS);
            let Some(id) = id else { return Err(("bad_message", None)) };
            let Some(text) = v["text"].as_str() else { return Err(("bad_message", Some(id.to_owned()))) };
            if text.chars().count() > MAX_TEXT_CHARS {
                return Err(("text_too_long", Some(id.to_owned())));
            }
            Ok(json!({"type": "insert", "id": id, "text": text}))
        }
        _ => Err(("bad_message", None)),
    }
}

/// True when the session cookie is a signed-in session. The sidecar decides, as for the entry route.
pub(crate) async fn session_ok(state: &ProxyState, headers: &HeaderMap) -> Result<bool, StatusCode> {
    let Some(host) = headers.get(header::HOST) else { return Ok(false) };
    let Some(cookie) = crate::headers::cookie_for_sidecar(headers, state.upstream.port()) else { return Ok(false) };
    if state.sessions.get(host.as_bytes(), cookie.as_bytes(), Instant::now()) {
        return Ok(true);
    }
    let _permit = state.sessions.flight.lock().await;
    if state.sessions.get(host.as_bytes(), cookie.as_bytes(), Instant::now()) {
        return Ok(true);
    }
    let checked = check_grant(state, host, &cookie, None).await?;
    if checked {
        state.sessions.insert(host.as_bytes().to_vec(), cookie.as_bytes().to_vec(), Instant::now());
    }
    Ok(checked)
}

// Shared history requires a current owner grant, even if sign-in was cached.
pub(crate) async fn diagnostics_allowed(state: &ProxyState, headers: &HeaderMap) -> Result<bool, StatusCode> {
    permission_allowed(state, headers, "diagnostics:read").await
}

pub(crate) async fn permission_allowed(state: &ProxyState, headers: &HeaderMap, scope: &str) -> Result<bool, StatusCode> {
    let Some(host) = headers.get(header::HOST) else { return Ok(false) };
    let Some(cookie) = crate::headers::cookie_for_sidecar(headers, state.upstream.port()) else { return Ok(false) };
    check_grant(state, host, &cookie, Some(scope)).await
}

async fn check_grant(state: &ProxyState, host: &hyper::header::HeaderValue, cookie: &hyper::header::HeaderValue, permission: Option<&str>) -> Result<bool, StatusCode> {
    let uri = state.upstream.http_uri("/api/auth/session").map_err(|_| StatusCode::BAD_GATEWAY)?;
    let req = hyper::Request::builder()
        .method("GET")
        .uri(uri)
        .header(header::HOST, host.clone())
        .header(header::COOKIE, cookie.clone())
        .body(Limited::new(Body::empty(), 1024))
        .map_err(|_| StatusCode::BAD_GATEWAY)?;
    let checked = tokio::time::timeout(SESSION_CHECK_TIMEOUT, async {
        let resp = state.client.request(req).await.map_err(|err| {
            tracing::warn!(error = %err, "native: sidecar unavailable");
            StatusCode::BAD_GATEWAY
        })?;
        let ok_status = resp.status().is_success();
        let body = Limited::new(resp.into_body(), 64 * 1024).collect().await.map_err(|_| StatusCode::BAD_GATEWAY)?.to_bytes();
        let session: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
        Ok::<bool, StatusCode>(ok_status && session["authenticated"] == true && permission.is_none_or(|required| {
            session["permissions"].as_array().is_some_and(|grants| grants.iter().any(|value| value == required))
        }))
    })
    .await
    .map_err(|_| {
        tracing::warn!("native: sidecar session check timed out");
        StatusCode::BAD_GATEWAY
    })??;
    Ok(checked)
}

fn same_origin(headers: &HeaderMap) -> bool {
    let Some(origin) = headers.get(header::ORIGIN) else { return true };
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok());
    matches!((origin.to_str().ok(), host), (Some(o), Some(h)) if o == format!("http://{h}"))
}

pub async fn handle(State(state): State<ProxyState>, headers: HeaderMap, upgrade: WebSocketUpgrade) -> Response {
    if !same_origin(&headers) {
        return (StatusCode::FORBIDDEN, "orbit: cross-origin native bridge refused").into_response();
    }
    match session_ok(&state, &headers).await {
        Ok(true) => {}
        Ok(false) => return (StatusCode::UNAUTHORIZED, "orbit: sign in first").into_response(),
        Err(status) => return (status, "orbit: sidecar unavailable").into_response(),
    }
    let hub = state.native.clone();
    upgrade.max_message_size(MAX_FRAME).max_frame_size(MAX_FRAME).on_upgrade(move |socket| session(hub, socket))
}

async fn session(hub: NativeHub, socket: WebSocket) {
    let (id, mut frames) = hub.register_client();
    let (mut tx, mut rx) = socket.split();
    let mut limiter = Limiter::default();
    loop {
        tokio::select! {
            out = frames.recv() => match out {
                Some(text) => {
                    if tx.send(Message::Text(text.into())).await.is_err() {
                        break;
                    }
                }
                None => {
                    let _ = tx.send(Message::Close(Some(CloseFrame { code: CLOSE_REPLACED, reason: "replaced".into() }))).await;
                    break;
                }
            },
            incoming = rx.next() => match incoming {
                Some(Ok(Message::Text(text))) => hub.client_message(id, text.as_str(), &mut limiter),
                Some(Ok(Message::Binary(_))) => hub.refuse(id, "bad_message", None),
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
            },
        }
    }
    hub.unregister_client(id);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn insert(id: &str, text: &str) -> String {
        json!({"type": "insert", "id": id, "text": text}).to_string()
    }

    #[test]
    fn messages_are_checked_and_rebuilt() {
        let c = parse_web_message(r#"{"type":"configure","dictate":"fn","enabled":true,"extra":1}"#).unwrap();
        assert_eq!(c, json!({"type": "configure", "enabled": true, "dictate": "fn"}));
        assert_eq!(parse_web_message(r#"{"type":"permissions","x":1}"#).unwrap(), json!({"type": "permissions"}));
        assert_eq!(parse_web_message(r#"{"type":"captureChord","x":1}"#).unwrap(), json!({"type": "captureChord"}));
        for mode in ["auto", "hold", "tap"] {
            let msg = json!({"type": "captureChord", "mode": mode, "x": 1}).to_string();
            assert_eq!(parse_web_message(&msg).unwrap(), json!({"type": "captureChord", "mode": mode}));
        }
        for bad_mode in [r#""Tap""#, r#""tap ""#, r#""both""#, "5", "null", "true", r#"["tap"]"#] {
            let msg = format!(r#"{{"type":"captureChord","mode":{bad_mode}}}"#);
            assert_eq!(parse_web_message(&msg).unwrap(), json!({"type": "captureChord"}), "{bad_mode}");
        }
        assert_eq!(parse_web_message(r#"{"type":"cancelCapture"}"#).unwrap(), json!({"type": "cancelCapture"}));
        assert_eq!(parse_web_message(r#"{"type":"indicate","phase":"listening","x":1}"#).unwrap(), json!({"type": "indicate", "phase": "listening"}));
        assert!(parse_web_message(r#"{"type":"indicate","phase":"dictated words"}"#).is_err());
        assert_eq!(parse_web_message(&insert("a", "hi")).unwrap()["text"], "hi");
        for bad in ["nope", "[]", r#"{"type":"boom"}"#, r#"{"type":"configure"}"#, r#"{"type":"configure","enabled":true,"talk":5}"#, r#"{"type":"insert","text":"x"}"#] {
            assert!(parse_web_message(bad).is_err(), "{bad}");
        }
        let long = "é".repeat(MAX_TEXT_CHARS + 1);
        assert_eq!(parse_web_message(&insert("a", &long)), Err(("text_too_long", Some("a".into()))));
        assert!(parse_web_message(&insert("a", &"é".repeat(MAX_TEXT_CHARS))).is_ok());
        assert_eq!(parse_web_message(&"x".repeat(MAX_FRAME + 1)), Err(("frame_too_large", None)));
        assert!(parse_web_message(&insert(&"i".repeat(129), "x")).is_err());
    }

    #[test]
    fn limiter_counts_inserts_and_all_commands_per_window() {
        let mut l = Limiter::default();
        let t = Instant::now();
        for _ in 0..MAX_INSERTS_PER_WINDOW {
            assert!(l.allow(true, t));
        }
        assert!(!l.allow(true, t), "11th insert");
        assert!(l.allow(false, t), "other commands still pass");
        assert!(l.allow(true, t + RATE_WINDOW), "the window slides");
        let mut m = Limiter::default();
        for _ in 0..MAX_COMMANDS_PER_WINDOW {
            assert!(m.allow(false, t));
        }
        assert!(!m.allow(false, t));
    }

    #[tokio::test]
    async fn hub_relays_both_ways_and_newest_client_wins() {
        let hub = NativeHub::new();
        let (a, mut a_rx) = hub.register_client();
        assert_eq!(a_rx.recv().await.unwrap(), r#"{"native":false,"type":"status"}"#);
        let mut lim = Limiter::default();
        hub.client_message(a, r#"{"type":"permissions"}"#, &mut lim);
        let err: Value = serde_json::from_str(&a_rx.recv().await.unwrap()).unwrap();
        assert_eq!(err["code"], "no_native");

        let mut cmds = hub.attach();
        assert_eq!(serde_json::from_str::<Value>(&a_rx.recv().await.unwrap()).unwrap()["native"], true);
        hub.client_message(a, &insert("r1", "hello"), &mut lim);
        assert_eq!(cmds.recv().await.unwrap(), json!({"type": "insert", "id": "r1", "text": "hello"}));
        hub.publish(json!({"type": "hold", "id": "talk", "phase": "down"}));
        assert_eq!(serde_json::from_str::<Value>(&a_rx.recv().await.unwrap()).unwrap()["phase"], "down");

        let (b, mut b_rx) = hub.register_client();
        assert_eq!(serde_json::from_str::<Value>(&b_rx.recv().await.unwrap()).unwrap()["native"], true);
        while a_rx.recv().await.is_some() {} // the old client's queue closes
        hub.unregister_client(a); // does not remove b
        hub.publish(json!({"type": "hold", "id": "talk", "phase": "up"}));
        assert_eq!(serde_json::from_str::<Value>(&b_rx.recv().await.unwrap()).unwrap()["phase"], "up");

        hub.detach();
        assert_eq!(serde_json::from_str::<Value>(&b_rx.recv().await.unwrap()).unwrap()["native"], false);
        hub.client_message(b, &insert("r2", "x"), &mut lim);
        let _ = b_rx.recv().await; // error frame
        let failed: Value = serde_json::from_str(&b_rx.recv().await.unwrap()).unwrap();
        assert_eq!((failed["type"].as_str(), failed["id"].as_str(), failed["ok"].as_bool()), (Some("inserted"), Some("r2"), Some(false)));
    }

    #[test]
    fn session_cache_expires_evicts_oldest_and_clears() {
        let cache = SessionCache::new();
        let t0 = Instant::now();
        cache.insert(b"127.0.0.1:4000".to_vec(), b"orbit_session=a".to_vec(), t0);
        assert!(cache.get(b"127.0.0.1:4000", b"orbit_session=a", t0));
        assert!(!cache.get(b"127.0.0.1:4001", b"orbit_session=a", t0), "host must match");
        assert!(!cache.get(b"127.0.0.1:4000", b"orbit_session=b", t0), "cookie must match");
        assert!(!cache.get(b"127.0.0.1:4000", b"orbit_session=a", t0 + SESSION_CACHE_TTL), "expires at TTL");

        for i in 0..(SESSION_CACHE_MAX + 2) {
            cache.insert(b"127.0.0.1:4000".to_vec(), format!("c={i}").into_bytes(), t0);
        }
        assert!(!cache.get(b"127.0.0.1:4000", b"c=0", t0), "oldest entry evicted past cap");
        assert!(cache.get(b"127.0.0.1:4000", format!("c={}", SESSION_CACHE_MAX + 1).as_bytes(), t0));
        cache.clear();
        assert!(!cache.get(b"127.0.0.1:4000", format!("c={}", SESSION_CACHE_MAX + 1).as_bytes(), t0));
    }

    #[tokio::test]
    async fn session_ok_coalesces_parallel_valid_checks_and_never_caches_refusals() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_route = hits.clone();
        let sidecar = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_addr = sidecar.local_addr().unwrap();
        let app = axum::Router::new().route(
            "/api/auth/session",
            axum::routing::get(move |headers: HeaderMap| {
                let hits_route = hits_route.clone();
                async move {
                    hits_route.fetch_add(1, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(15)).await;
                    let ok = headers.get("cookie").is_some_and(|c| c == "orbit_session=good");
                    ([("content-type", "application/json")], json!({"authenticated": ok}).to_string())
                }
            }),
        );
        tokio::spawn(async move { axum::serve(sidecar, app).await.unwrap() });

        let state = ProxyState::new(crate::upstream::Upstream::parse_loopback(&format!("http://{upstream_addr}")).unwrap(), Vec::new());
        let mut good = HeaderMap::new();
        good.insert(header::HOST, "127.0.0.1:9999".parse().unwrap());
        good.insert(header::COOKIE, "orbit_session=good".parse().unwrap());

        let burst: Vec<_> = (0..8).map(|_| session_ok(&state, &good)).collect();
        let outcomes = futures_util::future::join_all(burst).await;
        assert!(outcomes.iter().all(|r| *r == Ok(true)));
        assert_eq!(hits.load(Ordering::SeqCst), 1, "8 parallel valid checks coalesce to 1 upstream call");

        let mut bad = HeaderMap::new();
        bad.insert(header::HOST, "127.0.0.1:9999".parse().unwrap());
        bad.insert(header::COOKIE, "orbit_session=bad".parse().unwrap());
        assert_eq!(session_ok(&state, &bad).await, Ok(false));
        assert_eq!(session_ok(&state, &bad).await, Ok(false));
        assert_eq!(hits.load(Ordering::SeqCst), 3, "unauthenticated checks are never cached");

        state.sessions.clear();
        assert_eq!(session_ok(&state, &good).await, Ok(true));
        assert_eq!(hits.load(Ordering::SeqCst), 4, "clear invalidates positive cache immediately");
    }
}
