//! The helper socket (ADR-037): how the sidecar reaches the computer hub. Line JSON over a Unix-domain socket.
//!
//! - The socket sits in a private folder (0700) of the app data dir, mode 0600. If that path is too long for `sun_path`
//!   the folder goes under the temp dir instead (`orbit-<random>`, also 0700). A new path and a new token for each launch.
//! - A peer must have the same uid as the owner of the socket (`peer_cred`). Another uid is dropped without an answer.
//! - The first line must be `hello` with the launch token, within 5 s. A wrong token gets `BAD_TOKEN` and the connection closes.
//! - A line has at most 4 MiB (ADR-058: typed text may hold 200 000 characters). At most 4 connections. A connection idle for 10 minutes closes.
//! - The token and the path go to the sidecar on the stdin bootstrap line (ADR-040), never in env or argv. The token is never
//!   logged and no API answer holds it. The protocol is in `core/orbit-computer/PROTOCOL.md`.
use super::hub::{AgentCall, AppCall, ImproveCall, ComputerHub, HubError, RememberCall, ReplyDraftCall};
use crate::{
    enter::{constant_time_eq, random_hex, random_hex_n},
    sidecar::ComputerBootstrap,
};
use anyhow::Context;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{UnixListener, UnixStream, unix::OwnedReadHalf},
    task::JoinHandle,
    time::timeout,
};

pub const PROTOCOL_VERSION: u32 = 1;
pub const MAX_LINE: usize = 4 * 1024 * 1024;
const MAX_CONNECTIONS: usize = 4;
const HELLO_TIMEOUT: Duration = Duration::from_secs(5);
const IDLE_TIMEOUT: Duration = Duration::from_secs(600);
/// `sun_path` holds 104 bytes on macOS (108 on Linux). Stay under both.
const MAX_SOCKET_PATH: usize = 100;
const SOCKET_NAME: &str = "s.sock";
const GOAL_MAX_CHARS: usize = 2_000;

/// One line from the sidecar. Unknown fields are refused: no field can carry a runtime mode or a full-access flag.
#[derive(Debug, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Hello { token: String },
    /// `chat_id` is the Orbit chat of the calling thread (ADR-055). The sidecar takes it from its MCP credential, never from model text.
    PlannerResolve { app: String },
    Start { goal: String, apps: Vec<String>, session_id: String, #[serde(default)] chat_id: Option<String> },
    Reflex { session_id: String, screen_guard: bool },
    BlockShortcuts { session_id: String },
    Do { session_id: String, action: Value, #[serde(default)] tainted: bool, #[serde(default)] guard_off: bool },
    Halt { session_id: String },
    /// A struct variant, so that `deny_unknown_fields` applies to it too (a unit variant ignores extra fields).
    Status {},
    /// ADR-076: list, read or propose an app. A proposal changes nothing: the owner approves it on the Apps page. Not computer control.
    App {
        op: String,
        #[serde(default)] id: Option<String>,
        #[serde(default)] name: Option<String>,
        #[serde(default)] description: Option<String>,
        #[serde(default)] html: Option<String>,
        /// ADR-177: `html` (the default), `markdown` or `svg`. Only `create` reads it; an update keeps the kind of the artifact.
        #[serde(default)] kind: Option<String>,
        #[serde(default)] can_ask: bool,
    },
    /// ADR-085: propose one memory. It becomes an open suggestion: the owner accepts or denies it on the Memory page. Not computer control.
    Remember {
        text: String,
        #[serde(default)] source: Option<String>,
        #[serde(default)] source_ref: Option<orbit_store::SuggestionSource>,
    },
    /// ADR-102: save one reply draft. It waits for the owner on the Replies page and sends nothing. Not computer control.
    ReplyDraft {
        channel: String,
        #[serde(default)] from: Option<String>,
        message: String,
        text: String,
        #[serde(default)] source_ref: Option<String>,
    },
    /// Private sidecar lookup for Orbit-managed skills assigned to an agent.
    AgentRunSkills { agent_id: String, task: Option<String> },
    /// ADR-082: list the agents, say the capacity of the agent of a task, make a queued task for one of them, or propose a new agent. The sidecar then starts the run. Not computer control.
    Agent {
        op: String,
        #[serde(default)] title: Option<String>,
        #[serde(default)] detail: Option<String>,
        #[serde(default)] agent: Option<String>,
        #[serde(default)] parent_task_id: Option<String>,
        #[serde(default)] assignment_key: Option<String>,
        #[serde(default)] project_root: Option<String>,
        #[serde(default)] active_agent_ids: Vec<String>,
        #[serde(default)] name: Option<String>,
        #[serde(default)] role: Option<String>,
        #[serde(default)] soul: Option<String>,
        /// The sidecar sends `reportsTo`. The older snake case name stays valid.
        #[serde(default, alias = "reportsTo")] reports_to: Option<String>,
        #[serde(default)] tier: Option<String>,
        #[serde(default)] department: Option<String>,
        /// The task for `capacity`.
        #[serde(default, alias = "taskId")] task_id: Option<String>,
        /// ADR-181 (S5). The sidecar sets this when the caller is a chat that the owner started. The model cannot set it.
        #[serde(default)] ceo: Option<bool>,
        #[serde(default)] worker: Option<orbit_store::ProposedWorker>,
    },
    /// ADR-161: review how agents did, read a soul or an own skill, or edit one. All edits wait for owner review. Not computer control.
    Improve {
        op: String,
        #[serde(default)] kind: Option<String>,
        #[serde(default)] target: Option<String>,
        #[serde(default)] text: Option<String>,
        #[serde(default)] why: Option<String>,
        #[serde(default)] evidence: Option<Vec<String>>,
        #[serde(default, alias = "callerTaskId")] caller_task_id: Option<String>,
        #[serde(default)] source_ref: Option<orbit_store::SuggestionSource>,
    },
    /// Read enabled & trusted MCP plugins so agent sessions can attach external MCP servers.
    Plugin {
        op: String,
    },
    /// Read/advance workflows and step tasks so the sidecar can run workflows headlessly.
    Workflow {
        op: String,
        #[serde(default)] workflow_id: Option<String>,
        #[serde(default)] occurrence: Option<String>,
        #[serde(default)] run_id: Option<String>,
        #[serde(default)] checkout: Option<String>,
        #[serde(default)] step: Option<u32>,
        #[serde(default)] task_id: Option<String>,
        #[serde(default)] title: Option<String>,
        #[serde(default)] detail: Option<String>,
        #[serde(default)] agent_id: Option<String>,
        #[serde(default)] labels: Option<Vec<String>>,
        #[serde(default)] lane: Option<String>,
        #[serde(default)] note: Option<String>,
        #[serde(default)] at_ms: Option<i64>,
    },
}

pub fn parse_command(line: &str) -> Result<Command, HubError> {
    serde_json::from_str(line).map_err(|_| HubError::new("BAD_REQUEST", "the command is not valid: check cmd and the field names"))
}

/// The socket that a launch runs. Drop it to stop the server and remove the socket file.
pub struct ComputerSocket {
    path: PathBuf,
    token: String,
    /// A folder to remove too (the temp fallback only).
    own_dir: Option<PathBuf>,
    task: JoinHandle<()>,
}

impl ComputerSocket {
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// What the sidecar needs: the socket path and the launch token. It goes on the bootstrap line only. Do not log it.
    pub fn bootstrap(&self) -> ComputerBootstrap {
        ComputerBootstrap { socket_path: self.path.display().to_string(), token: self.token.clone() }
    }
}

impl Drop for ComputerSocket {
    fn drop(&mut self) {
        self.task.abort();
        let _ = std::fs::remove_file(&self.path);
        if let Some(dir) = &self.own_dir {
            let _ = std::fs::remove_dir(dir);
        }
    }
}

fn private_dir(dir: &Path) -> anyhow::Result<()> {
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir).with_context(|| format!("create {}", dir.display()))?;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).with_context(|| format!("chmod {}", dir.display()))
}

/// `<data>/computer/s.sock`, or a random folder under the temp dir when that path is too long.
fn socket_dir(data: &Path) -> anyhow::Result<(PathBuf, bool)> {
    let primary = data.join("computer");
    if primary.join(SOCKET_NAME).as_os_str().len() <= MAX_SOCKET_PATH {
        return Ok((primary, false));
    }
    Ok((std::env::temp_dir().join(format!("orbit-{}", random_hex_n::<6>()?)), true))
}

/// Bind the socket and start the server. Needs a tokio runtime.
pub fn start(hub: ComputerHub, data: &Path) -> anyhow::Result<ComputerSocket> {
    let (dir, own) = socket_dir(data)?;
    private_dir(&dir)?;
    let path = dir.join(SOCKET_NAME);
    anyhow::ensure!(path.as_os_str().len() <= MAX_SOCKET_PATH, "the socket path is too long");
    let _ = std::fs::remove_file(&path); // a stale file of a crashed launch
    let listener = UnixListener::bind(&path).with_context(|| format!("bind {}", path.display()))?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    let own_uid = std::fs::metadata(&path)?.uid();
    let token = random_hex().context("make the computer token")?;
    let task = serve(hub, listener, Arc::from(token.as_str()), own_uid);
    tracing::info!(path = %path.display(), "computer socket ready");
    Ok(ComputerSocket { path, token, own_dir: own.then_some(dir), task })
}

/// The accept loop. `own_uid` is the uid that a peer must have. Public so a test can use a socket of its own.
pub fn serve(hub: ComputerHub, listener: UnixListener, token: Arc<str>, own_uid: u32) -> JoinHandle<()> {
    tokio::spawn(async move {
        let live = Arc::new(AtomicUsize::new(0));
        loop {
            let stream = match listener.accept().await {
                Ok((stream, _)) => stream,
                Err(err) => {
                    tracing::warn!(error = %err, "computer socket: accept failed");
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    continue;
                }
            };
            if live.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
                live.fetch_sub(1, Ordering::SeqCst);
                continue; // dropped: the peer sees a closed connection
            }
            let (hub, token, live) = (hub.clone(), token.clone(), live.clone());
            tokio::spawn(async move {
                connection(hub, stream, token, own_uid).await;
                live.fetch_sub(1, Ordering::SeqCst);
            });
        }
    })
}

/// True when the peer uid is known and equal to the owner uid.
pub fn uid_ok(peer: std::io::Result<u32>, own: u32) -> bool {
    matches!(peer, Ok(uid) if uid == own)
}

enum LineError {
    TooLong,
    Bad,
}

async fn read_line(r: &mut BufReader<OwnedReadHalf>) -> Result<Option<String>, LineError> {
    let mut buf = Vec::new();
    let n = (&mut *r).take(MAX_LINE as u64 + 1).read_until(b'\n', &mut buf).await.map_err(|_| LineError::Bad)?;
    if n == 0 {
        return Ok(None);
    }
    if buf.last() != Some(&b'\n') {
        return if buf.len() > MAX_LINE { Err(LineError::TooLong) } else { Ok(None) }; // the peer closed in the middle of a line
    }
    buf.pop();
    if buf.last() == Some(&b'\r') {
        buf.pop();
    }
    String::from_utf8(buf).map(Some).map_err(|_| LineError::Bad)
}

fn error_line(err: &HubError) -> Value {
    let mut line = json!({"ok": false, "code": err.code, "message": err.message});
    if let Some(helper) = &err.helper_code {
        line["helper_code"] = helper.clone().into(); // ADR-059
    }
    line
}

async fn write_line(w: &mut tokio::net::unix::OwnedWriteHalf, v: &Value) -> bool {
    w.write_all(format!("{v}\n").as_bytes()).await.is_ok()
}

async fn connection(hub: ComputerHub, stream: UnixStream, token: Arc<str>, own_uid: u32) {
    if !uid_ok(stream.peer_cred().map(|c| c.uid()), own_uid) {
        tracing::warn!("computer socket: a peer with another uid was dropped");
        return;
    }
    let (read, mut write) = stream.into_split();
    let mut read = BufReader::new(read);
    let first = match timeout(HELLO_TIMEOUT, read_line(&mut read)).await {
        Ok(Ok(Some(line))) => line,
        _ => return,
    };
    let hello_ok = matches!(parse_command(&first), Ok(Command::Hello { token: t }) if constant_time_eq(t.as_bytes(), token.as_bytes()));
    if !hello_ok {
        tracing::warn!("computer socket: a connection failed the hello");
        let _ = write_line(&mut write, &error_line(&HubError::new("BAD_TOKEN", "say hello with the launch token first"))).await;
        return;
    }
    let status = hub.status().await;
    let hello = json!({"ok": true, "cmd": "hello", "protocol": PROTOCOL_VERSION, "backend": status["backend"], "live": false});
    if !write_line(&mut write, &hello).await {
        return;
    }
    loop {
        let line = match timeout(IDLE_TIMEOUT, read_line(&mut read)).await {
            Ok(Ok(Some(line))) => line,
            Ok(Err(LineError::TooLong)) => {
                let _ = write_line(&mut write, &error_line(&HubError::new("LINE_TOO_LONG", "a line has at most 4 MiB"))).await;
                return;
            }
            _ => return,
        };
        let reply = dispatch(&hub, &line).await;
        if !write_line(&mut write, &reply).await {
            return;
        }
    }
}

/// Run one line and build the answer. With control off only `status`, `app`, `agent` and `improve` run.
pub async fn dispatch(hub: &ComputerHub, line: &str) -> Value {
    let result = match parse_command(line) {
        Err(e) => Err(e),
        Ok(Command::Hello { .. }) => Err(HubError::new("BAD_REQUEST", "hello was already said")),
        Ok(Command::Status {}) => {
            let mut v = hub.status().await;
            v["ok"] = true.into();
            v["cmd"] = "status".into();
            Ok(v)
        }
        Ok(Command::App { op, id, name, description, html, kind, can_ask }) => hub.app_command(AppCall { op, id, name, description, html, kind, can_ask }).await,
        Ok(Command::AgentRunSkills { agent_id, task }) => hub.task_skills(agent_id, task).await,
        Ok(Command::Remember { text, source, source_ref }) => hub.remember_command(RememberCall { text, source, source_ref }).await,
        Ok(Command::ReplyDraft { channel, from, message, text, source_ref }) => hub.reply_draft_command(ReplyDraftCall { channel, from, message, text, source_ref }).await,
        Ok(Command::Agent { op, title, detail, agent, parent_task_id, assignment_key, project_root, active_agent_ids, name, role, soul, reports_to, tier, department, task_id, ceo, worker }) => {
            hub.agent_command(AgentCall { op, title, detail, agent, parent_task_id, assignment_key, project_root, active_agent_ids, name, role, soul, reports_to, tier, department, task_id, ceo, worker }).await
        }
        Ok(Command::Improve { op, kind, target, text, why, evidence, caller_task_id, source_ref }) => {
            hub.improve_command(ImproveCall { op, kind, target, text, why, evidence, caller_task_id, source_ref }).await
        }
        Ok(Command::Plugin { op }) => hub.plugin_command(op).await,
        Ok(Command::Workflow { op, workflow_id, occurrence, run_id, checkout, step, task_id, title, detail, agent_id, labels, lane, note, at_ms }) => {
            hub.workflow_command(super::hub::WorkflowCall { op, workflow_id, occurrence, run_id, checkout, step, task_id, title, detail, agent_id, labels, lane, note, at_ms }).await
        }
        Ok(Command::PlannerResolve { app }) => hub.planner_resolve(&app).await,
        Ok(Command::Start { goal, apps, session_id, chat_id }) if goal.chars().count() <= GOAL_MAX_CHARS => {
            hub.start_for_chat(chat_id.as_deref(), &session_id, &goal, &apps).await
        }
        Ok(Command::Start { .. }) => Err(HubError::new("BAD_REQUEST", "the goal is too long")),
        Ok(Command::Reflex { session_id, screen_guard }) => hub.first_command(&session_id, screen_guard).await,
        Ok(Command::BlockShortcuts { session_id }) => {
            hub.block_shortcuts(&session_id);
            Ok(json!({"ok":true}))
        }
        Ok(Command::Do { session_id, action, tainted, guard_off }) => {
            if tainted || !guard_off {
                hub.block_shortcuts(&session_id);
            }
            hub.act(&session_id, &action, tainted).await
        }
        Ok(Command::Halt { session_id }) => {
            if hub.enabled().await { hub.halt(Some(&session_id), "sidecar").await } else { Err(HubError::new("COMPUTER_OFF", "computer control is off")) }
        }
    };
    result.unwrap_or_else(|e| error_line(&e))
}

#[cfg(test)]
mod error_line_tests {
    use super::*;

    #[test]
    fn a_helper_refusal_line_carries_helper_code_and_other_errors_do_not() {
        let line = error_line(&HubError::helper_refused(Some("app_not_running")));
        assert_eq!((line["code"].as_str(), line["helper_code"].as_str()), (Some("HELPER_REFUSED"), Some("app_not_running")));
        assert!(error_line(&HubError::new("BUSY", "x")).get("helper_code").is_none());
    }
}
