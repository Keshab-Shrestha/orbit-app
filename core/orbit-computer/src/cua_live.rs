//! Stage 5 (ADR-053): `LiveClient` keeps one `cua-driver mcp --direct` child. It is a separate type from `ReadOnlyProbe`.
//!
//! - The child gets the scrubbed environment and a private HOME. Telemetry must be confirmed disabled before it starts.
//! - Only `ToolCall` values go out, and a `ToolCall` can only name one of the 8 allowed tools. `call_by_name` refuses any
//!   other name before any I/O.
//! - One call has 30 seconds. A timeout, a crash, a line over 1 MiB or a `Cancel` kills the child and ends the client.
//!   The call is then of unknown outcome. The client never sends it again, and a dead client does no I/O.
//! - Dropping the client kills the child.
use crate::cua_allow::check_tools;
use crate::cua_args::{Tool, ToolCall};
use crate::cua_env::{EnvError, driver_command, ensure_telemetry_disabled, ensure_telemetry_disabled_cached};
use crate::cua_probe::{LineRx, spawn_line_reader};
use crate::driver::{Cancel, DriverError};
use serde_json::{Value, json};
use std::io::Write;
use std::path::Path;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::mpsc::RecvTimeoutError;
use std::time::{Duration, Instant};

pub const CALL_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_PAGES: usize = 10;
const PROTOCOL_VERSION: &str = "2025-06-18";
/// How often a waiting call looks at the `Cancel` flag.
const CANCEL_POLL: Duration = Duration::from_millis(20);

#[derive(Debug)]
pub enum LiveError {
    Env(EnvError),
    Spawn(String),
    Handshake(String),
    MissingTools(Vec<String>),
    /// The name is not one of the 8 allowed tools. Nothing was sent.
    NotAllowed(String),
    Driver(DriverError),
}

impl std::fmt::Display for LiveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Env(e) => write!(f, "{e}"),
            Self::Spawn(e) => write!(f, "cannot start the driver: {e}"),
            Self::Handshake(e) => write!(f, "driver handshake failed: {e}"),
            Self::MissingTools(m) => write!(f, "allowed tools missing from the driver: {}", m.join(", ")),
            Self::NotAllowed(n) => write!(f, "tool `{}` is not allowed: nothing was sent", n.chars().take(32).collect::<String>()),
            Self::Driver(e) => write!(f, "driver call failed: {e:?}"),
        }
    }
}

impl std::error::Error for LiveError {}

impl From<EnvError> for LiveError {
    fn from(e: EnvError) -> Self {
        Self::Env(e)
    }
}

/// The answer to one `tools/call`. `rpc_error` means the driver refused the request itself, so nothing ran.
#[derive(Debug, Clone, PartialEq)]
pub struct Reply {
    pub is_error: bool,
    pub rpc_error: bool,
    /// The `structuredContent` object, or an empty object.
    pub structured: Value,
}

#[derive(Debug)]
pub struct LiveClient {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: LineRx,
    next_id: u64,
    alive: bool,
    call_timeout: Duration,
}

impl Drop for LiveClient {
    fn drop(&mut self) {
        self.kill();
    }
}

impl LiveClient {
    /// Telemetry off, start `<bin> mcp --direct`, initialize, and check that the 8 tools exist.
    pub fn start(bin: &Path, home: &Path) -> Result<Self, LiveError> {
        Self::start_with(bin, home, CALL_TIMEOUT)
    }

    pub fn start_with(bin: &Path, home: &Path, call_timeout: Duration) -> Result<Self, LiveError> {
        Self::start_inner(bin, home, call_timeout, false)
    }

    /// ADR-060: for the warm pool. The telemetry check runs once for each driver file and home (a marker file in the home).
    pub fn start_cached(bin: &Path, home: &Path, call_timeout: Duration) -> Result<Self, LiveError> {
        Self::start_inner(bin, home, call_timeout, true)
    }

    fn start_inner(bin: &Path, home: &Path, call_timeout: Duration, cached: bool) -> Result<Self, LiveError> {
        if cached {
            ensure_telemetry_disabled_cached(bin, home)?;
        } else {
            ensure_telemetry_disabled(bin, home)?;
        }
        let mut child = driver_command(bin, home)
            .args(["mcp", "--direct"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| LiveError::Spawn(format!("{}: {e}", bin.display())))?;
        let stdin = child.stdin.take();
        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            let _ = child.wait();
            return Err(LiveError::Spawn("no stdout".into()));
        };
        let mut client = Self { child, stdin, lines: spawn_line_reader(stdout), next_id: 1, alive: true, call_timeout };
        client.handshake()?;
        Ok(client)
    }

    fn result_of(&mut self, msg: Value) -> Result<Value, DriverError> {
        msg.get("result").cloned().ok_or(DriverError::Crash).inspect_err(|_| self.kill())
    }

    fn handshake(&mut self) -> Result<(), LiveError> {
        let hs = |e: DriverError| LiveError::Handshake(format!("{e:?}"));
        let init = json!({ "protocolVersion": PROTOCOL_VERSION, "capabilities": {}, "clientInfo": { "name": "orbit-live", "version": "0" } });
        let msg = self.request("initialize", init, None).map_err(hs)?;
        self.result_of(msg).map_err(hs)?;
        self.send(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).map_err(hs)?;
        let mut all: Vec<Value> = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let params = cursor.as_ref().map_or(json!({}), |c| json!({ "cursor": c }));
            let msg = self.request("tools/list", params, None).map_err(hs)?;
            let page = self.result_of(msg).map_err(hs)?;
            let Some(tools) = page.get("tools").and_then(Value::as_array) else {
                return Err(LiveError::Handshake("tools/list has no tools array".into()));
            };
            all.extend(tools.iter().cloned());
            match page.get("nextCursor").and_then(Value::as_str) {
                Some(c) => cursor = Some(c.to_string()),
                None => {
                    let report = check_tools(&json!({ "tools": all })).map_err(|e| LiveError::Handshake(e.to_string()))?;
                    return if report.is_complete() { Ok(()) } else { Err(LiveError::MissingTools(report.missing)) };
                }
            }
        }
        Err(LiveError::Handshake("tools/list has too many pages".into()))
    }

    pub fn is_alive(&self) -> bool {
        self.alive
    }

    /// Kill the child now. The client stays dead.
    pub fn kill(&mut self) {
        self.alive = false;
        self.stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }

    fn send(&mut self, msg: &Value) -> Result<(), DriverError> {
        let stdin = self.stdin.as_mut().ok_or(DriverError::Crash)?;
        let mut line = msg.to_string();
        line.push('\n');
        stdin.write_all(line.as_bytes()).and_then(|_| stdin.flush()).map_err(|_| DriverError::Crash)
    }

    /// Send one request and wait for its answer. Any failure kills the child. Nothing is sent twice.
    fn request(&mut self, method: &str, params: Value, cancel: Option<&Cancel>) -> Result<Value, DriverError> {
        if !self.alive {
            return Err(DriverError::Crash);
        }
        if cancel.is_some_and(Cancel::is_set) {
            self.kill();
            return Err(DriverError::Cancelled);
        }
        let id = self.next_id;
        self.next_id += 1;
        if let Err(e) = self.send(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })) {
            self.kill();
            return Err(e);
        }
        let deadline = Instant::now() + self.call_timeout;
        loop {
            if cancel.is_some_and(Cancel::is_set) {
                self.kill();
                return Err(DriverError::Cancelled);
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                self.kill();
                return Err(DriverError::Timeout);
            }
            let line = match self.lines.recv_timeout(left.min(CANCEL_POLL)) {
                Ok(Ok(l)) => l,
                Ok(Err(_)) | Err(RecvTimeoutError::Disconnected) => {
                    self.kill();
                    return Err(DriverError::Crash);
                }
                Err(RecvTimeoutError::Timeout) => continue,
            };
            // Lines that are not JSON, notifications and other ids are skipped.
            let Ok(msg) = serde_json::from_slice::<Value>(&line) else { continue };
            if msg.get("id").and_then(Value::as_u64) != Some(id) {
                continue;
            }
            return Ok(msg);
        }
    }

    /// One tool call. `Cancel` kills the child at once. After any `Err` the client is dead and the outcome is unknown.
    pub fn call(&mut self, call: &ToolCall, cancel: &Cancel) -> Result<Reply, DriverError> {
        let msg = self.request("tools/call", json!({ "name": call.tool().name(), "arguments": call.args() }), Some(cancel))?;
        if msg.get("error").is_some() {
            return Ok(Reply { is_error: true, rpc_error: true, structured: json!({}) });
        }
        let result = self.result_of(msg)?;
        Ok(Reply {
            is_error: result.get("isError").and_then(Value::as_bool).unwrap_or(false),
            rpc_error: false,
            structured: result.get("structuredContent").filter(|v| v.is_object() || v.is_array()).cloned().unwrap_or_else(|| json!({})),
        })
    }

    /// For a name that comes from outside. A name that is not one of the 8 allowed tools is refused before any I/O.
    pub fn call_by_name(&mut self, name: &str, args: Value, cancel: &Cancel) -> Result<Reply, LiveError> {
        let tool = Tool::from_name(name).ok_or_else(|| LiveError::NotAllowed(name.into()))?;
        self.call(&ToolCall { tool, args }, cancel).map_err(LiveError::Driver)
    }
}
