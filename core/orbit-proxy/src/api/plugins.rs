//! Plugins (ADR-027, ADR-084): MCP servers that the owner added, kept in `orbit-store`. `POST /plugins/{id}/test` starts the command
//! of a plugin that is on and trusted, asks it for its tools, and stops it (`mcp_probe`). It keeps the result in the store.
//! Both stdio and HTTP probes report the same stages. One test runs at a time. The answers never hold an env value: the store has none.
use super::{ApiError, blocking, items, json, mcp_probe, read_json};
use crate::state::ProxyState;
use axum::{
    Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use orbit_store::{NewPlugin, PluginPatch};
use serde_json::json;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicU64, Ordering},
};
use std::time::Duration;
use tokio::sync::oneshot;

#[derive(Clone, Default)]
pub(super) struct Tests(Arc<Mutex<Option<Probe>>>);
struct Probe {
    id: String,
    token: String,
    stage: &'static str,
    cancel: Option<oneshot::Sender<()>>,
}

// The request owns the slot. Dropping it on disconnect also drops the
// kill-on-drop process and clears the activity seen by other windows.
struct Slot(Tests);
impl Drop for Slot {
    fn drop(&mut self) {
        self.0.0.lock().unwrap().take();
    }
}

impl Tests {
    fn start(&self, id: &str) -> Result<(Slot, oneshot::Receiver<()>), ApiError> {
        static SERIAL: AtomicU64 = AtomicU64::new(0);
        let mut current = self.0.lock().unwrap();
        if current.is_some() {
            return Err(refuse(
                StatusCode::CONFLICT,
                "test_running",
                "Another test is running. Wait for it to end.",
            ));
        }
        let (tx, rx) = oneshot::channel();
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default();
        let token = format!("{}-{}", now.as_nanos(), SERIAL.fetch_add(1, Ordering::Relaxed));
        *current = Some(Probe {
            id: id.to_owned(),
            token,
            stage: "starting",
            cancel: Some(tx),
        });
        Ok((Slot(self.clone()), rx))
    }
}

async fn cancel(State(state): State<ProxyState>, Path((id, token)): Path<(String, String)>) -> Result<Response, ApiError> {
    let mut current = state.api.mcp_tests.0.lock().unwrap();
    if let Some(probe) = current.as_mut()
        && probe.id == id
        && probe.token == token
        && let Some(sender) = probe.cancel.take()
        && sender.send(()).is_ok()
    {
        probe.stage = "stopping";
        return Ok(StatusCode::NO_CONTENT.into_response());
    }
    Err(refuse(StatusCode::CONFLICT, "test_changed", "This test is no longer running."))
}

/// A test ends after this time, also when the server stays silent.
const TEST_LIMIT: Duration = Duration::from_secs(20);

pub fn routes() -> Router<ProxyState> {
    Router::new()
        .route("/plugins", get(list).post(create))
        .route("/plugins/status", get(status))
        .route("/plugins/{id}", get(one).patch(update).delete(remove))
        .route("/plugins/{id}/test", post(test))
        .route("/plugins/{id}/test/{token}", delete(cancel))
}

async fn list(State(state): State<ProxyState>) -> Result<Response, ApiError> {
    Ok(items(&blocking(&state, |s| s.list_plugins()).await?))
}

async fn one(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.get_plugin(&id)).await?))
}

async fn create(State(state): State<ProxyState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let input: NewPlugin = read_json(&headers, body).await?;
    Ok(json(StatusCode::CREATED, &blocking(&state, move |s| s.create_plugin(input)).await?))
}

async fn update(State(state): State<ProxyState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    #[cfg(target_os = "macos")]
    let patch = {
        #[derive(serde::Deserialize)]
        #[serde(deny_unknown_fields, rename_all="camelCase")]
        struct Pin { expected_source: String, version: String }
        #[derive(serde::Deserialize)]
        #[serde(untagged)]
        enum Change { Pin(Pin), Access(PluginPatch) }
        match read_json::<Change>(&headers, body).await? {
            Change::Access(patch) => patch,
            Change::Pin(pin) => {
                let (_slot, _cancel) = state.api.mcp_tests.start(&id)?;
                let changed = blocking(&state, move |s|s.change_plugin_version(&id, &pin.expected_source, &pin.version)).await?;
                return Ok(json(StatusCode::OK,&changed));
            }
        }
    };
    #[cfg(not(target_os = "macos"))]
    let patch: PluginPatch = read_json(&headers, body).await?;
    Ok(json(StatusCode::OK, &blocking(&state, move |s| s.update_plugin(&id, patch)).await?))
}

async fn remove(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    blocking(&state, move |s| s.delete_plugin(&id)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// `{"available": true}`: Orbit can test an MCP server that is a command.
async fn status(State(state): State<ProxyState>) -> Response {
    if let Some(p) = state.api.mcp_tests.0.lock().unwrap().as_ref() {
        return json(
            StatusCode::OK,
            &json!({"available":true,"probe":{"id":p.id,"token":p.token,"stage":p.stage}}),
        );
    }
    json(StatusCode::OK, &json!({"available": true}))
}

fn refuse(status: StatusCode, code: &'static str, message: &'static str) -> ApiError {
    ApiError::new(status, code, message)
}

/// The owner presses "Test connection". The plugin must be on and trusted: a test starts its command on this Mac.
/// A server that fails is a normal answer (`200` with the status `failed`); a plugin that may not be tested is a refusal.
async fn test(State(state): State<ProxyState>, Path(id): Path<String>) -> Result<Response, ApiError> {
    let tests = &state.api.mcp_tests;
    let (_slot, cancelled) = tests.start(&id)?;
    let lookup = id.clone();
    let plugin = blocking(&state, move |s| s.get_plugin(&lookup)).await?;
    if !plugin.enabled {
        return Err(refuse(
            StatusCode::CONFLICT,
            "plugin_off",
            "Switch the plugin on before you test it.",
        ));
    }
    if !plugin.trusted {
        return Err(refuse(
            StatusCode::CONFLICT,
            "plugin_untrusted",
            "Mark the plugin as trusted first. A test starts its command on your Mac.",
        ));
    }
    let stage = |value| {
        if let Some(probe) = tests.0.lock().unwrap().as_mut()
            && probe.cancel.is_some()
        {
            probe.stage = value;
        }
    };
    let run = async {
        #[cfg(target_os = "macos")]
        if let Some(enter) = &state.enter
            && matches!(plugin.source.as_str(), "https://app.viralexplainers.com/mcp" | "https://connect.composio.dev/mcp"
                | "https://mcp.linear.app/mcp" | "https://mcp.sentry.dev/mcp"
                | "https://mcp.render.com/mcp" | "https://mcp.notion.com/mcp"
                | "https://mcp.higgsfield.ai/mcp" | "https://mcp.figma.com/mcp")
        {
            stage("discovering");
            return mcp_probe::account(enter.plugin_channel(), &id, TEST_LIMIT).await;
        }
        mcp_probe::observe(&plugin.source, TEST_LIMIT, &stage).await
    };
    let result = tokio::select! {
        biased;
        _=cancelled => None,
        result=run => Some(result),
    };
    // A cancellation that won the lock must never overwrite the previous test.
    let accepted = tests.0.lock().unwrap().as_mut().is_some_and(|probe| {
        probe.stage = "saving";
        probe.cancel.take().is_some()
    });
    let Some(result) = result.filter(|_| accepted) else {
        return Err(refuse(StatusCode::CONFLICT, "test_cancelled", "Connection test stopped."));
    };
    let tested = blocking(&state, move |s| {
        s.record_plugin_test(&id, result.ready, &result.detail, &result.tools)
    })
    .await?;
    Ok(json(StatusCode::OK, &tested))
}
