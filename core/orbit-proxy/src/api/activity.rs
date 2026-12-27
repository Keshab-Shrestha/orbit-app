// Engine-owned receipts. Record only fixed categories, never request bodies, resource names,
// query strings or client identity. Receiving a successful HTTP response is not job completion.
use super::*;
use serde::Deserialize;
use std::{
    fs,
    io::Write,
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Serialize, Deserialize)]
struct Receipt {
    id: String,
    at: u64,
    cursor: u64,
    area: String,
    operation: String,
    outcome: String,
}
#[derive(Default, Serialize, Deserialize)]
struct History {
    cursor: u64,
    rows: Vec<Receipt>,
}
#[derive(Default)]
pub(super) struct Journal {
    path: Option<PathBuf>,
    history: History,
    durable: bool,
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
impl Journal {
    pub(super) fn open(dir: &Path) -> Self {
        let path = dir.join("activity-receipts.json");
        let mut history: History = match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice(&bytes) {
                Ok(h) => h,
                Err(_) => return Self::default(),
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => History::default(),
            Err(_) => return Self::default(),
        };
        history.rows.truncate(100);
        for row in &mut history.rows {
            if row.outcome == "Pending" {
                row.outcome = "Uncertain".into()
            }
        }
        Self {
            history,
            path: Some(path),
            durable: true,
        }
    }
    fn persist(&self) -> std::io::Result<()> {
        let path = self
            .path
            .as_ref()
            .ok_or_else(|| std::io::Error::other("unavailable"))?;
        let temp = path.with_extension(format!("{}.tmp", std::process::id()));
        let mut file = orbit_store::private_fs::file()
            .write(true)
            .create_new(true)
            .open(&temp)?;
        let result = (|| {
            file.write_all(&serde_json::to_vec(&self.history)?)?;
            file.sync_all()?;
            fs::rename(&temp, path)
        })();
        if result.is_err() {
            let _ = fs::remove_file(temp);
        }
        result
    }
    fn record(&mut self, mut row: Receipt) {
        self.history.cursor += 1;
        row.cursor = self.history.cursor;
        self.history.rows.retain(|old| old.id != row.id);
        self.history.rows.insert(0, row);
        self.history.rows.truncate(100);
        self.durable = self.persist().is_ok();
    }
}
// Independent launcher probes. No client-controlled paths or installation authority.
pub(super) async fn ready(
    State(state): State<ProxyState>,
    headers: axum::http::HeaderMap,
) -> Response {
    if headers
        .get("orbit-studio-action")
        .is_some_and(|v| v == "installed")
    {
        let Ok(trial) = std::env::var("ORBIT_INSTALL_TRIAL") else {
            return StatusCode::NOT_FOUND.into_response();
        };
        let Some(dir) = state.api.data_dir() else {
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        };
        if trial.len() != 32 || !trial.bytes().all(|b| b.is_ascii_hexdigit()) {
            return StatusCode::BAD_REQUEST.into_response();
        }
        let path = dir.join(format!("install-ready-{trial}"));
        return match orbit_store::private_fs::file()
            .create_new(true)
            .write(true)
            .open(path)
        {
            Ok(_) => StatusCode::NO_CONTENT,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => StatusCode::NO_CONTENT,
            Err(_) => StatusCode::SERVICE_UNAVAILABLE,
        }
        .into_response();
    }
    if std::env::var_os("ORBIT_STUDIO_RUN").is_some()
        && let Some(dir) = state.api.data_dir()
    {
        let label = headers
            .get("orbit-studio-build")
            .and_then(|v| v.to_str().ok());
        if let Some(label @ ("Baseline" | "Preview")) = label {
            let marker = if headers
                .get("orbit-studio-action")
                .is_some_and(|v| v == "restore")
            {
                "studio-restore"
            } else {
                "studio-rendered"
            };
            if fs::write(dir.join(marker), label).is_err() {
                return StatusCode::SERVICE_UNAVAILABLE.into_response();
            }
        } else {
            return StatusCode::BAD_REQUEST.into_response();
        }
    } else {
        return StatusCode::NOT_FOUND.into_response();
    }
    StatusCode::NO_CONTENT.into_response()
}
pub(super) async fn list(
    State(state): State<ProxyState>,
    headers: axum::http::HeaderMap,
) -> Response {
    match crate::native::diagnostics_allowed(&state, &headers).await {
        Ok(true) => (),
        Ok(false) => return StatusCode::FORBIDDEN.into_response(),
        Err(status) => return status.into_response(),
    }
    let journal = state.api.journal.lock().await;
    json(
        StatusCode::OK,
        &serde_json::json!({"cursor":journal.history.cursor,"durable":journal.durable,"rows":journal.history.rows}),
    )
}
async fn write(state: &ProxyState, row: Receipt) {
    let journal = state.api.journal.clone();
    let _ = tokio::task::spawn_blocking(move || journal.blocking_lock().record(row)).await;
}
// If the client leaves mid-request, the operation may still have taken effect.
// Never replay a mutation to determine its outcome.
struct InFlight(Option<Receipt>, Arc<tokio::sync::Mutex<Journal>>);
impl Drop for InFlight {
    fn drop(&mut self) {
        if let Some(mut row) = self.0.take() {
            row.outcome = "Uncertain".into();
            let journal = self.1.clone();
            tokio::task::spawn_blocking(move || journal.blocking_lock().record(row));
        }
    }
}
pub(super) async fn observe(state: &ProxyState, req: Request, next: Next) -> Response {
    let path = req.uri().path();
    let path = path.strip_prefix(super::PREFIX).unwrap_or(path);
    let mut parts = path.trim_start_matches('/').split('/');
    let area = match parts.next() {
        Some("computer") => "Computer access",
        Some("iphone") => "Phone connection",
        Some("backgrounds") => "Background image",
        Some("hub") => "Skill hub",
        Some("tasks") => "Assignment",
        Some("workflows") => "Workflow",
        Some("routines") => "Schedule",
        Some("plugins") => "Plugin",
        Some("improvements") => "Improvement",
        Some("agents") => "Agent",
        Some("brain" | "memory") => "Memory",
        Some("preferences") => "Preferences",
        Some("workspace") => "Workspace",
        Some("skills") => "Skill",
        Some("projects") => "Project",
        Some("replies") => "Reply",
        _ => return next.run(req).await,
    };
    let operation = match *req.method() {
        Method::DELETE if area == "Plugin" && path.contains("/test/") => "Cancel check",
        Method::DELETE => "Remove",
        Method::PATCH | Method::PUT => "Update",
        Method::POST if path.ends_with("/run") => "Start run",
        Method::POST if path.contains("/executions/") => "Control run",
        Method::POST if path.ends_with("/run-lane") => "Change lane",
        Method::POST if path.ends_with("/test") => "Check",
        Method::POST if path.ends_with("/approve") => "Approve",
        Method::POST if path.ends_with("/revert") => "Revert",
        Method::POST if path.ends_with("/reject") => "Reject",
        Method::POST if path.ends_with("/install") => "Install",
        Method::POST if path.ends_with("/uninstall") => "Uninstall",
        Method::POST => "Request",
        _ => return next.run(req).await,
    };
    let Ok(id) = crate::enter::random_hex_n::<12>() else {
        return next.run(req).await;
    };
    let mut row = Receipt {
        id,
        at: now(),
        cursor: 0,
        area: area.into(),
        operation: operation.into(),
        outcome: "Pending".into(),
    };
    write(state, row.clone()).await;
    let mut guard = InFlight(Some(row.clone()), state.api.journal.clone());
    let mut response = next.run(req).await;
    guard.0 = None;
    row.outcome = if response.status().is_success() {
        "Answered"
    } else if response.status().is_client_error() {
        "Refused"
    } else {
        "Uncertain"
    }
    .into();
    if let Ok(value) = HeaderValue::from_str(&row.id) {
        response.headers_mut().insert("orbit-request-id", value);
    }
    write(state, row).await;
    response
}
