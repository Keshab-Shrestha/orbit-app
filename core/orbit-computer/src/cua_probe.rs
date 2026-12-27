//! Stage 4 probe (ADR-052): a minimal MCP client over stdio that sends NO input.
//! `ReadOnlyProbe` has no method that calls an input tool. The only tool call it can make is a `HostReadTool`.
//! The 30 second deadline covers the whole probe. Dropping the probe kills the driver process.
use crate::cua_allow::{ToolReport, check_tools};
use crate::cua_env::{EnvError, driver_command, ensure_telemetry_disabled};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};

pub(crate) type LineRx = Receiver<Result<Vec<u8>, String>>;
use std::time::{Duration, Instant};

pub const PROBE_TIMEOUT: Duration = Duration::from_secs(30);
pub(crate) const MAX_LINE: u64 = 1024 * 1024;
const MAX_PAGES: usize = 10;
const PROTOCOL_VERSION: &str = "2025-06-18";

/// The tools that stage 4 may call. Both read only.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostReadTool {
    CheckPermissions,
}

impl HostReadTool {
    fn name(self) -> &'static str {
        match self {
            Self::CheckPermissions => "check_permissions",
        }
    }
}

#[derive(Debug)]
pub enum ProbeError {
    Env(EnvError),
    Spawn(String),
    Timeout,
    DriverExited,
    Io(String),
    BadResponse(String),
    DriverError(String),
    MissingTools(Vec<String>),
}

impl std::fmt::Display for ProbeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Env(e) => write!(f, "{e}"),
            Self::Spawn(e) => write!(f, "cannot start the driver: {e}"),
            Self::Timeout => write!(f, "the driver did not answer in time: probe stopped"),
            Self::DriverExited => write!(f, "the driver closed its output before it answered"),
            Self::Io(e) => write!(f, "driver pipe error: {e}"),
            Self::BadResponse(e) => write!(f, "bad driver response: {e}"),
            Self::DriverError(e) => write!(f, "the driver returned an error: {e}"),
            Self::MissingTools(m) => write!(f, "allowed tools missing from the driver: {}", m.join(", ")),
        }
    }
}

impl std::error::Error for ProbeError {}

impl From<EnvError> for ProbeError {
    fn from(e: EnvError) -> Self {
        Self::Env(e)
    }
}

/// Reads newline-framed output on a thread. A line over `MAX_LINE` bytes ends the stream with an error.
pub(crate) fn spawn_line_reader(stdout: ChildStdout) -> LineRx {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            let mut buf = Vec::new();
            match (&mut reader).take(MAX_LINE).read_until(b'\n', &mut buf) {
                Ok(0) => return,
                Ok(_) if buf.last() != Some(&b'\n') && buf.len() as u64 >= MAX_LINE => {
                    let _ = tx.send(Err("driver line is too long".into()));
                    return;
                }
                Ok(_) => {
                    if tx.send(Ok(buf)).is_err() {
                        return;
                    }
                }
                Err(e) => {
                    let _ = tx.send(Err(e.to_string()));
                    return;
                }
            }
        }
    });
    rx
}

#[derive(Debug)]
pub struct ReadOnlyProbe {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: LineRx,
    next_id: u64,
    deadline: Instant,
}

impl Drop for ReadOnlyProbe {
    fn drop(&mut self) {
        self.stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl ReadOnlyProbe {
    /// Starts `<bin> mcp --direct` with the scrubbed environment. `--direct` keeps the runtime in this process:
    /// on macOS a bare `mcp` proxies to a separate CuaDriver.app that Orbit does not control.
    pub fn start(bin: &Path, home: &Path, timeout: Duration) -> Result<Self, ProbeError> {
        let mut child = driver_command(bin, home)
            .args(["mcp", "--direct"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| ProbeError::Spawn(format!("{}: {e}", bin.display())))?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().ok_or_else(|| ProbeError::Spawn("no stdout".into()))?;
        let rx = spawn_line_reader(stdout);
        Ok(Self { child, stdin, lines: rx, next_id: 1, deadline: Instant::now() + timeout })
    }

    fn send(&mut self, msg: &Value) -> Result<(), ProbeError> {
        let stdin = self.stdin.as_mut().ok_or(ProbeError::DriverExited)?;
        let mut line = msg.to_string();
        line.push('\n');
        stdin.write_all(line.as_bytes()).and_then(|_| stdin.flush()).map_err(|e| ProbeError::Io(e.to_string()))
    }

    fn request(&mut self, method: &str, params: Value) -> Result<Value, ProbeError> {
        let id = self.next_id;
        self.next_id += 1;
        self.send(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))?;
        loop {
            let left = self.deadline.saturating_duration_since(Instant::now());
            let line = match self.lines.recv_timeout(left) {
                Ok(Ok(l)) => l,
                Ok(Err(e)) => return Err(ProbeError::Io(e)),
                Err(RecvTimeoutError::Timeout) => return Err(ProbeError::Timeout),
                Err(RecvTimeoutError::Disconnected) => return Err(ProbeError::DriverExited),
            };
            // Lines that are not JSON, or are notifications or other ids, are skipped.
            let Ok(msg) = serde_json::from_slice::<Value>(&line) else { continue };
            if msg.get("id").and_then(Value::as_u64) != Some(id) {
                continue;
            }
            if let Some(err) = msg.get("error") {
                return Err(ProbeError::DriverError(err.to_string().chars().take(200).collect()));
            }
            return msg.get("result").cloned().ok_or_else(|| ProbeError::BadResponse("no result".into()));
        }
    }

    pub fn initialize(&mut self) -> Result<Value, ProbeError> {
        let result = self.request(
            "initialize",
            json!({ "protocolVersion": PROTOCOL_VERSION, "capabilities": {}, "clientInfo": { "name": "orbit-probe", "version": "0" } }),
        )?;
        self.send(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))?;
        Ok(result)
    }

    /// Returns one `{ "tools": [...] }` value. It follows `nextCursor` for a bounded number of pages.
    pub fn list_tools(&mut self) -> Result<Value, ProbeError> {
        let mut all: Vec<Value> = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let params = cursor.as_ref().map_or(json!({}), |c| json!({ "cursor": c }));
            let page = self.request("tools/list", params)?;
            match page.get("tools").and_then(Value::as_array) {
                Some(t) => all.extend(t.iter().cloned()),
                None => return Err(ProbeError::BadResponse("tools/list has no tools array".into())),
            }
            match page.get("nextCursor").and_then(Value::as_str) {
                Some(c) => cursor = Some(c.to_string()),
                None => return Ok(json!({ "tools": all })),
            }
        }
        Err(ProbeError::BadResponse("tools/list has too many pages".into()))
    }

    /// The only tool call of the stage 4 client.
    pub fn call_host_read(&mut self, tool: HostReadTool) -> Result<Value, ProbeError> {
        self.request("tools/call", json!({ "name": tool.name(), "arguments": {} }))
    }
}

#[derive(Debug)]
pub struct ProbeReport {
    pub tools: ToolReport,
    pub permissions: Value,
}

/// The whole probe: telemetry off, start, initialize, list, check the allowlist, check_permissions, exit.
pub fn run_probe(bin: &Path, home: &Path, timeout: Duration) -> Result<ProbeReport, ProbeError> {
    ensure_telemetry_disabled(bin, home)?;
    let mut probe = ReadOnlyProbe::start(bin, home, timeout)?;
    probe.initialize()?;
    let list = probe.list_tools()?;
    let tools = check_tools(&list).map_err(|e| ProbeError::BadResponse(e.to_string()))?;
    if !tools.is_complete() {
        return Err(ProbeError::MissingTools(tools.missing));
    }
    let permissions = probe.call_host_read(HostReadTool::CheckPermissions)?;
    Ok(ProbeReport { tools, permissions })
}
