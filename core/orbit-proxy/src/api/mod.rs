//! The `/orbit/api` surface (ADR-023): JSON over HTTP for Orbit's own data, claimed before the sidecar.
//!
//! Rules for every route except `/health`:
//! - The caller needs the same sign-in as the UI: the session cookie, checked with the sidecar.
//! - A call that is not GET needs `Origin` equal to the page's own origin and `Content-Type: application/json`.
//!   A GET may leave out `Origin` (browsers do for same-origin reads); if it has one, it must match.
//!   `Sec-Fetch-Site`, when present, must be `same-origin` or `none`.
//! - A body has at most [`MAX_BODY`] bytes.
//! - Errors are `{"error":{"code","message"}}`. Every answer has `Orbit-Api-Version` and `Cache-Control: no-store`.
//!
//! The UI is the only writer here. No model or agent path calls these routes.
mod activity;
mod agents;
mod apps;
mod backgrounds;
mod brain;
mod computer;
mod dashboard;
mod error;
mod folder_dialog;
mod hub;
mod hub_flags;
mod hub_net;
mod improvements;
mod memory;
mod notyet;
mod plugins;
mod preferences;
mod projects;
mod replies;
mod routines;
mod sidecar;
mod git_activity;
pub mod git_cache;
mod mcp_probe;
mod skills;
mod workspace;
mod workspace_read;
mod tasks;
mod usage;
mod workflows;

pub use error::ApiError;

use crate::state::ProxyState;
use axum::{
    Router,
    body::{self, Body},
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::get,
};
use orbit_store::{Change, Store};
use serde::{Serialize, de::DeserializeOwned};
use std::{
    convert::Infallible,
    ffi::OsString,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};
use tokio::sync::broadcast;

pub const PREFIX: &str = "/orbit/api";
pub const VERSION: u32 = 1;
/// Largest request body. One soul text of 20 000 characters fits.
pub const MAX_BODY: usize = 512 * 1024;
const MAX_STREAMS: usize = 8;
const EVENT_BACKLOG: usize = 256;
const KEEP_ALIVE: Duration = Duration::from_secs(15);

/// The data side of the proxy. Cheap to clone.
#[derive(Clone)]
pub struct ApiState {
    journal: Arc<tokio::sync::Mutex<activity::Journal>>,
    store: Option<Arc<Store>>,
    events: broadcast::Sender<Change>,
    streams: Arc<AtomicUsize>,
    /// The home folder that the skill reader uses (`<home>/.claude/skills`). Taken from `HOME` at start, so a test can give its own.
    pub(crate) home: Option<PathBuf>,
    /// The folder where Orbit keeps its own skills (`<data dir>/skills`). `None` without a data folder: then no skill is written (ADR-083).
    skills_dir: Option<PathBuf>,
    /// One MCP test at a time: a test starts a process on the Mac (ADR-084).
    mcp_tests: plugins::Tests,
    /// The outbound side of the community hub (ADR-090): two fixed hosts and a 10 minute index cache.
    hub: hub_net::HubNet,
}

impl ApiState {
    pub(super) fn data_dir(&self) -> Option<&Path> {
        self.skills_dir.as_deref().and_then(Path::parent)
    }
    /// No store: every data route answers 503 `store_unavailable`. This is the default of `ProxyState::new`.
    pub fn unavailable() -> Self {
        Self { journal:Arc::default(),store: None, events: broadcast::channel(EVENT_BACKLOG).0, streams: Arc::default(), home: home_from_env(), skills_dir: None, mcp_tests: plugins::Tests::default(), hub: hub_net::HubNet::default() }
    }

    /// Open `<dir>/orbit.sqlite`. On a failure the state is "unavailable" and the error is logged: the app still runs.
    pub fn open(dir: &Path) -> Self {
        let (events, _) = broadcast::channel(EVENT_BACKLOG);
        let sender = events.clone();
        let notify: orbit_store::Notifier = Arc::new(move |change| {
            let _ = sender.send(change); // no listener is fine
        });
        match Store::open(dir, notify) {
            Ok(store) => Self { journal:Arc::new(tokio::sync::Mutex::new(activity::Journal::open(dir))),store: Some(started(store, dir)), events, streams: Arc::default(), home: home_from_env(), skills_dir: Some(dir.join("skills")), mcp_tests: plugins::Tests::default(), hub: hub_net::HubNet::default() },
            Err(err) => {
                tracing::error!(error = %err, dir = %dir.display(), "the Orbit store did not open");
                Self::unavailable()
            }
        }
    }

    /// Use `home` instead of `HOME` for the skill reader. For tests.
    pub fn with_home(mut self, home: PathBuf) -> Self {
        self.home = Some(home);
        self
    }

    /// Tests only: read the hub from these base addresses (plain HTTP, on this machine) instead of the two GitHub hosts.
    pub fn with_hub_bases(mut self, api_base: &str, raw_base: &str) -> Self {
        self.hub = hub_net::HubNet::with_bases(api_base, raw_base);
        self
    }

    /// Send a change notice to the open event streams. No listener is fine.
    pub(crate) fn notify(&self, change: Change) {
        let _ = self.events.send(change);
    }

    pub fn store(&self) -> Option<&Arc<Store>> {
        self.store.as_ref()
    }

    pub(crate) fn require_store(&self) -> Result<Arc<Store>, ApiError> {
        self.store.clone().ok_or_else(|| ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "store_unavailable", "the Orbit data file is not open"))
    }
}

/// Share the store and start the 2 second poll of the agent files (ADR-154).
fn started(store: Store, dir: &Path) -> Arc<Store> {
    let store = Arc::new(store);
    // Never import the real user's library into an isolated or secondary profile.
    let library = home_from_env().filter(|home| cfg!(target_os = "macos") && dir == home.join(".orbit"));
    store.start_agent_poll_with_library(library);
    store
}

fn home_from_env() -> Option<PathBuf> {
    std::env::var_os("HOME").filter(|h| !h.is_empty()).map(PathBuf::from)
}

/// Where the data file lives: `ORBIT_DATA_DIR`, else the data dir of the spawned sidecar, else nowhere.
pub fn data_dir(spawn_dir: Option<&Path>) -> Option<PathBuf> {
    data_dir_from(std::env::var_os("ORBIT_DATA_DIR"), spawn_dir)
}

fn data_dir_from(env: Option<OsString>, spawn_dir: Option<&Path>) -> Option<PathBuf> {
    env.filter(|d| !d.is_empty()).map(PathBuf::from).or_else(|| spawn_dir.map(Path::to_path_buf))
}

pub fn routes(state: ProxyState) -> Router<ProxyState> {
    let guarded = Router::new()
        .merge(agents::routes())
        .merge(backgrounds::routes())
        .merge(improvements::routes())
        .merge(preferences::routes())
        .merge(tasks::routes())
        .merge(memory::routes())
        .merge(brain::routes())
        .merge(workflows::routes())
        .merge(routines::routes())
        .merge(projects::routes())
        .merge(skills::routes())
        .merge(hub::routes())
        .merge(plugins::routes())
        .merge(dashboard::routes())
        .merge(usage::routes())
        .merge(replies::routes())
        .merge(computer::routes())
        .merge(notyet::routes())
        .merge(workspace::routes())
        .merge(folder_dialog::routes())
        .route("/iphone", get(crate::phone::status).post(crate::phone::manage))
        .route("/activity/receipts",get(activity::list))
        .route("/activity/ready",axum::routing::post(activity::ready))
        .route("/events", get(events))
        .route_layer(middleware::from_fn_with_state(state.clone(), guard));
    Router::new().route("/health", get(health)).merge(guarded).merge(apps::routes().layer(middleware::from_fn_with_state(state, apps::access))).fallback(|| async { ApiError::not_found() }).layer(middleware::map_response(stamp))
}

async fn stamp(mut resp: Response) -> Response {
    let h = resp.headers_mut();
    h.insert("orbit-api-version", HeaderValue::from(VERSION));
    // A route may set its own cache rule (a background picture does, ADR-169).
    h.entry(header::CACHE_CONTROL).or_insert(HeaderValue::from_static("no-store"));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    resp
}

async fn health(State(state): State<ProxyState>) -> Response {
    let store = if state.api.store.is_some() { "ready" } else { "unavailable" };
    json(StatusCode::OK, &serde_json::json!({"api": VERSION, "store": store}))
}

/// The same-origin rule, split out so tests can reach it.
fn origin_ok(method: &Method, headers: &HeaderMap) -> bool {
    let Some(host) = headers.get(header::HOST).and_then(|h| h.to_str().ok()) else { return false };
    if let Some(site) = headers.get("sec-fetch-site")
        && !matches!(site.to_str(), Ok("same-origin" | "none"))
    {
        return false;
    }
    match headers.get(header::ORIGIN) {
        Some(origin) => origin.to_str().is_ok_and(|o| o == format!("http://{host}")),
        None => matches!(*method, Method::GET | Method::HEAD),
    }
}

async fn guard(State(state): State<ProxyState>, req: Request, next: Next) -> Response {
    if !origin_ok(req.method(), req.headers()) {
        return ApiError::new(StatusCode::FORBIDDEN, "forbidden_origin", "this call must come from the Orbit window").into_response();
    }
    match crate::native::session_ok(&state, req.headers()).await {
        Ok(true) => {}
        Ok(false) => return ApiError::new(StatusCode::UNAUTHORIZED, "unauthorized", "sign in first").into_response(),
        Err(_) => return ApiError::new(StatusCode::BAD_GATEWAY, "sidecar_unavailable", "the sign-in check did not answer").into_response(),
    }
    // A cached positive session check does not authorize a scoped operation.
    let read = matches!(*req.method(), Method::GET | Method::HEAD);
    let resource = req.uri().path().trim_start_matches('/').split('/').next().unwrap_or("");
    let required = match (resource, read) {
        ("usage", _) => Some("diagnostics:read"),
        ("iphone", true) => Some("access:read"),
        ("iphone", false) => Some("access:write"),
        ("workspace" | "dialog", _) => Some("filesystem:read"),
        ("preferences" | "backgrounds", false) => Some("settings:write"),
        ("plugins" | "mcp" | "hub" | "skills", false) => Some("providers:manage"),
        ("computer" | "improvements" | "local-backup", false) => Some("environment:maintain"),
        ("brain", true) if req.uri().path().starts_with("/brain/journal") => Some("orchestration:read"),
        ("brain", false) if matches!(req.uri().path(), "/brain/search" | "/brain/rag") => Some("orchestration:read"),
        ("activity", false) | (_, true) => None,
        _ => Some("orchestration:operate"),
    };
    if let Some(scope) = required {
        match crate::native::permission_allowed(&state, req.headers(), scope).await {
            Ok(true) => {}
            Ok(false) => return ApiError::new(StatusCode::FORBIDDEN, "permission_required", scope).into_response(),
            Err(_) => return ApiError::new(StatusCode::BAD_GATEWAY, "sidecar_unavailable", "permission check unavailable").into_response(),
        }
    }
    activity::observe(&state,req,next).await
}

pub(crate) fn json<T: Serialize>(status: StatusCode, value: &T) -> Response {
    match serde_json::to_vec(value) {
        Ok(bytes) => (status, [(header::CONTENT_TYPE, "application/json")], bytes).into_response(),
        Err(err) => {
            tracing::error!(error = %err, "could not write a JSON answer");
            ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", "could not write the answer").into_response()
        }
    }
}

/// Read and check a JSON body: type, size, shape. Unknown fields are refused.
pub(crate) async fn read_json<T: DeserializeOwned>(headers: &HeaderMap, body: Body) -> Result<T, ApiError> {
    let is_json = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.split(';').next().is_some_and(|t| t.trim().eq_ignore_ascii_case("application/json")));
    if !is_json {
        return Err(ApiError::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_media_type", "send Content-Type: application/json"));
    }
    let bytes = body::to_bytes(body, MAX_BODY)
        .await
        .map_err(|_| ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large", format!("the body is larger than {MAX_BODY} bytes")))?;
    serde_json::from_slice(&bytes).map_err(|err| {
        if !err.is_data() {
            return ApiError::new(StatusCode::BAD_REQUEST, "invalid_json", err.to_string());
        }
        // serde repeats the wrong value in most messages. A body can hold private text, so only a field name is repeated.
        let text = err.to_string();
        let message = if text.starts_with("unknown field") || text.starts_with("missing field") {
            text.split(", expected").next().unwrap_or_default().to_owned()
        } else {
            "the body has a wrong shape or a value of the wrong type".to_owned()
        };
        ApiError::new(StatusCode::BAD_REQUEST, "invalid_body", message)
    })
}

/// Run a store call on a blocking thread. The store is synchronous and takes a lock.
/// The call gets the `Arc`, because starting a folder sync needs a handle that the reader thread keeps.
pub(crate) async fn blocking<T: Send + 'static>(
    state: &ProxyState,
    work: impl FnOnce(&Arc<Store>) -> orbit_store::Result<T> + Send + 'static,
) -> Result<T, ApiError> {
    let store = state.api.require_store()?;
    match tokio::task::spawn_blocking(move || work(&store)).await {
        Ok(result) => result.map_err(ApiError::from),
        Err(err) => {
            tracing::error!(error = %err, "a store call stopped");
            Err(ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", "the store call stopped"))
        }
    }
}

pub(crate) fn items<T: Serialize>(items: &[T]) -> Response {
    json(StatusCode::OK, &serde_json::json!({ "items": items }))
}

/// Counts open event streams. The count goes down when the stream is dropped.
struct StreamSlot(Arc<AtomicUsize>);

impl StreamSlot {
    fn take(counter: &Arc<AtomicUsize>) -> Option<Self> {
        let n = counter.fetch_add(1, Ordering::SeqCst);
        if n >= MAX_STREAMS {
            counter.fetch_sub(1, Ordering::SeqCst);
            return None;
        }
        Some(Self(counter.clone()))
    }
}

impl Drop for StreamSlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Server-Sent Events. First `ready`, then one `change` per committed change: `{"collection","id","kind"}`.
/// When the client falls behind, it gets `reset`: load everything again.
async fn events(State(state): State<ProxyState>) -> Response {
    if state.api.require_store().is_err() {
        return ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "store_unavailable", "the Orbit data file is not open").into_response();
    }
    let Some(slot) = StreamSlot::take(&state.api.streams) else {
        return ApiError::new(StatusCode::TOO_MANY_REQUESTS, "too_many_streams", format!("at most {MAX_STREAMS} event streams")).into_response();
    };
    let rx = state.api.events.subscribe();
    let stream = futures_util::stream::unfold((rx, slot, true), |(mut rx, slot, first)| async move {
        if first {
            let ready = Event::default().event("ready").data(format!("{{\"api\":{VERSION}}}"));
            return Some((Ok::<_, Infallible>(ready), (rx, slot, false)));
        }
        match rx.recv().await {
            Ok(change) => {
                let data = serde_json::to_string(&change).unwrap_or_else(|_| "{}".into());
                Some((Ok(Event::default().event("change").data(data)), (rx, slot, false)))
            }
            Err(broadcast::error::RecvError::Lagged(_)) => Some((Ok(Event::default().event("reset").data("{}")), (rx, slot, false))),
            Err(broadcast::error::RecvError::Closed) => None,
        }
    });
    Sse::new(stream).keep_alive(KeepAlive::new().interval(KEEP_ALIVE).text("keep-alive")).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&'static str, &'static str)]) -> HeaderMap {
        pairs.iter().map(|(k, v)| (axum::http::HeaderName::from_static(k), HeaderValue::from_static(v))).collect()
    }

    #[test]
    fn the_env_dir_beats_the_sidecar_dir() {
        let spawn = Path::new("/spawn");
        assert_eq!(data_dir_from(Some("/env".into()), Some(spawn)), Some(PathBuf::from("/env")));
        assert_eq!(data_dir_from(Some("".into()), Some(spawn)), Some(PathBuf::from("/spawn")));
        assert_eq!(data_dir_from(None, Some(spawn)), Some(PathBuf::from("/spawn")));
        assert_eq!(data_dir_from(None, None), None);
    }

    #[test]
    fn writes_need_the_own_origin_and_reads_may_leave_it_out() {
        let host = ("host", "127.0.0.1:3790");
        assert!(origin_ok(&Method::GET, &headers(&[host])));
        assert!(!origin_ok(&Method::POST, &headers(&[host])));
        assert!(origin_ok(&Method::POST, &headers(&[host, ("origin", "http://127.0.0.1:3790")])));
        assert!(!origin_ok(&Method::POST, &headers(&[host, ("origin", "http://evil.test")])));
        assert!(!origin_ok(&Method::GET, &headers(&[host, ("origin", "https://127.0.0.1:3790")])));
        assert!(!origin_ok(&Method::GET, &headers(&[host, ("sec-fetch-site", "cross-site")])));
        assert!(origin_ok(&Method::GET, &headers(&[host, ("sec-fetch-site", "same-origin")])));
        assert!(!origin_ok(&Method::GET, &headers(&[])));
    }
}
