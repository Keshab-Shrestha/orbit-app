//! Stage 3: bounded host-only stdio channel and a cached read-only driver. No native input API.
use super::{ComputerHub, HubError};
use orbit_computer::{
    action::Action,
    driver::{AppInfo, Cancel, Driver, DriverError, Effect, Element, Target, WindowSnapshot},
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    process::Stdio,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::{mpsc, oneshot, watch},
    time::{Instant, timeout},
};

pub struct Request {
    pub command: Value,
    pub reply: oneshot::Sender<Value>,
}
struct Cache {
    status: Value,
    app: Option<(String, AppInfo)>,
    snapshot: Result<WindowSnapshot, DriverError>,
}
#[derive(Clone)]
pub struct Screen {
    tx: mpsc::Sender<Request>,
    cache: Arc<Mutex<Cache>>,
    generation: Arc<AtomicU64>,
}
impl Screen {
    pub fn channel() -> (Self, mpsc::Receiver<Request>) {
        let (tx, rx) = mpsc::channel(16);
        (
            Self {
                tx,
                cache: Arc::new(Mutex::new(Cache { status: json!({"available":false}), app: None, snapshot: Err(DriverError::NoWindow) })),
                generation: Arc::new(AtomicU64::new(1)),
            },
            rx,
        )
    }
    pub async fn request(&self, command: Value) -> Result<Value, HubError> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .try_send(Request { command, reply: tx })
            .map_err(|_| HubError::new("HELPER_OFFLINE", "the screen helper is unavailable or busy"))?;
        let reply = timeout(Duration::from_secs(5), rx)
            .await
            .map_err(|_| HubError::new("HELPER_TIMEOUT", "the screen helper did not answer"))?
            .map_err(|_| HubError::new("HELPER_OFFLINE", "the screen helper stopped"))?;
        if reply["ok"] != true {
            return Err(HubError::helper_refused(reply["code"].as_str()));
        }
        Ok(reply)
    }
    /// ADR-061: a command with no answer awaited. It is dropped when the queue is full, and the helper's reply is ignored. For the
    /// two notes that must not slow an input: an agent input (grace window) and the release of held input.
    pub fn send_nowait(&self, command: Value) -> bool {
        let (reply, _) = oneshot::channel();
        self.tx.try_send(Request { command, reply }).is_ok()
    }
    pub fn status(&self) -> Value {
        self.cache.lock().unwrap_or_else(|e| e.into_inner()).status.clone()
    }
    pub fn publish(&self, mut value: Value) {
        value["available"] = true.into();
        self.cache.lock().unwrap_or_else(|e| e.into_inner()).status = value;
    }
    pub fn offline(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        let mut c = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        c.status = json!({"available":false});
        c.app = None;
        c.snapshot = Err(DriverError::Crash);
    }
    pub fn driver(&self) -> Box<dyn Driver> {
        Box::new(self.clone())
    }
    pub async fn resolve(&self, name: &str) -> Result<(), HubError> {
        // Clear first: a failed resolution must never reuse an earlier process identity.
        self.cache.lock().unwrap_or_else(|e| e.into_inner()).app = None;
        let reply = self.request(json!({"cmd":"resolve","app":name})).await?;
        let app = &reply["app"];
        let pid = number(&app["pid"])?;
        let bundle = short(&app["bundle_id"])?;
        let info = AppInfo { pid, bundle_id: Some(bundle), name: short(&app["name"])? };
        self.cache.lock().unwrap_or_else(|e| e.into_inner()).app = Some((name.to_owned(), info));
        Ok(())
    }
    pub async fn read(&self, app: &AppInfo) -> Result<bool, HubError> {
        self.cache.lock().unwrap_or_else(|e| e.into_inner()).snapshot = Err(DriverError::NoWindow);
        let reply = self.request(json!({"cmd":"look","pid":app.pid,"bundle_id":app.bundle_id})).await?;
        let r = &reply["result"];
        if number(&r["pid"])? != app.pid || r["bundle_id"].as_str() != app.bundle_id.as_deref() {
            return Err(bad_frame());
        }
        let rows = r["elements"].as_array().filter(|v| v.len() <= 250).ok_or_else(bad_frame)?;
        let mut elements = rows
            .iter()
            .map(|e| Ok(Element { id: number(&e["id"])?, role: short(&e["role"])?, label: label(&e["label"])? }))
            .collect::<Result<Vec<_>, HubError>>()?;
        // Leave room under the agent socket's 32 KiB frame limit, including Unicode and JSON escaping.
        let total = elements.len();
        let mut bytes = 0;
        elements.retain(|e| {
            bytes += serde_json::to_vec(&json!({"id":e.id,"role":e.role,"label":e.label})).map_or(20_001, |v| v.len());
            bytes <= 20_000
        });
        let truncated = r["truncated"] == true || elements.len() < total;
        // A focus the byte budget dropped stays named: a focused id with no element is an unseen focus, which the policy
        // treats as a possible secret field for a key or a type with no element (fail closed).
        let focused = if r["focused"].is_null() { None } else { Some(number(&r["focused"])?) };
        let snapshot = WindowSnapshot {
            complete: false,
            app: app.clone(),
            window_id: number(&r["window_id"])?,
            generation: self.generation.load(Ordering::SeqCst),
            elements,
            focused,
            title: String::new(),
            paths: Vec::new(),
            texts: Vec::new(),
            frames: std::collections::BTreeMap::new(), // ADR-070: the read-only helper path gives no element frames
            others: Vec::new(),                        // ADR-074: and no list of other windows
        };
        self.cache.lock().unwrap_or_else(|e| e.into_inner()).snapshot = Ok(snapshot);
        Ok(truncated)
    }
}
fn bad_frame() -> HubError {
    HubError::new("HELPER_PROTOCOL", "invalid screen helper reply")
}
fn number(v: &Value) -> Result<u32, HubError> {
    v.as_u64().and_then(|n| u32::try_from(n).ok()).filter(|n| *n > 0).ok_or_else(bad_frame)
}
fn label(v: &Value) -> Result<String, HubError> {
    v.as_str().filter(|s| s.chars().count() <= 200).map(str::to_owned).ok_or_else(bad_frame)
}
fn short(v: &Value) -> Result<String, HubError> {
    let s = label(v)?;
    if s.is_empty() { Err(bad_frame()) } else { Ok(s) }
}
impl Driver for Screen {
    fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }
    fn resolve_app(&mut self, name: &str) -> Option<AppInfo> {
        self.cache.lock().unwrap_or_else(|e| e.into_inner()).app.as_ref().filter(|(n, _)| n == name).map(|(_, a)| a.clone())
    }
    fn look(&mut self, app: &AppInfo, cancel: &Cancel) -> Result<WindowSnapshot, DriverError> {
        if cancel.is_set() {
            return Err(DriverError::Cancelled);
        }
        let mut c = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        let result = std::mem::replace(&mut c.snapshot, Err(DriverError::NoWindow));
        result.and_then(|w| if &w.app == app { Ok(w) } else { Err(DriverError::NoWindow) })
    }
    fn act(&mut self, _: &Target, _: &Action, _: &Cancel) -> Result<Effect, DriverError> {
        Ok(Effect::Refused)
    }
}

pub struct Bridge {
    stop: watch::Sender<bool>,
    task: tokio::task::JoinHandle<()>,
}
impl Bridge {
    pub fn start(hub: ComputerHub, bin: PathBuf) -> Self {
        let (screen, rx) = Screen::channel();
        hub.attach_screen(screen.clone());
        let (stop, stopped) = watch::channel(false);
        let task = tokio::spawn(async move {
            let (mut screen, mut rx, mut stopped) = (screen, rx, stopped);
            let mut delay = Duration::from_millis(250);
            loop {
                if *stopped.borrow() || stopped.has_changed().is_err() { break; }
                let started = Instant::now();
                run(hub.clone(), screen, bin.clone(), rx, stopped.clone()).await;
                if *stopped.borrow() || stopped.has_changed().is_err() { break; }
                if started.elapsed() >= Duration::from_secs(30) {
                    delay = Duration::from_millis(250);
                }
                tokio::select! {
                    _ = stopped.changed() => break,
                    _ = tokio::time::sleep(delay) => {}
                }
                delay = (delay * 2).min(Duration::from_secs(8));
                (screen, rx) = Screen::channel();
                hub.attach_screen(screen.clone());
            }
        });
        Self { stop, task }
    }
    pub async fn shutdown(self) {
        let _ = self.stop.send(true);
        let _ = self.task.await;
    }
}
async fn run(hub: ComputerHub, screen: Screen, bin: PathBuf, mut requests: mpsc::Receiver<Request>, mut stopped: watch::Receiver<bool>) {
    let child = Command::new(bin).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true).spawn();
    let Ok(mut child) = child else {
        screen.offline();
        return;
    };
    let (Some(mut input), Some(output)) = (child.stdin.take(), child.stdout.take()) else {
        screen.offline();
        return;
    };
    let mut output = BufReader::new(output);
    let mut buffer = Vec::new();
    let mut pending: HashMap<String, oneshot::Sender<Value>> = HashMap::new();
    let mut next = 0u64;
    let mut tick = tokio::time::interval(Duration::from_millis(500));
    let mut last = Instant::now();
    let mut ready = false;
    loop {
        let mut limited = (&mut output).take(2_000_001u64.saturating_sub(buffer.len() as u64));
        tokio::select! {
            _ = stopped.changed() => break,
            _ = child.wait() => break,
            read = limited.read_until(b'\n', &mut buffer) => {
                if !matches!(read, Ok(n) if n > 0) || buffer.len() > 2_000_000 { break; }
                let frame = serde_json::from_slice::<Value>(&buffer);
                buffer.clear();
                let Ok(frame) = frame else { break; };
                if frame["event"] == "ready" {
                    if ready || frame["version"] != 1 || frame["read_only"] != true { break; }
                    ready = true;
                    last = Instant::now();
                } else if frame["event"] == "state" {
                    if !ready { break; }
                    last = Instant::now();
                    screen.publish(frame.clone());
                    if let Some((sid, true)) = hub.helper_lease()
                        && (frame["session_id"].as_str() != Some(&sid)
                            || frame["haltReady"] != true
                            || frame["permissions"]["accessibility"] != true
                            || frame["permissions"]["screenRecording"] != true)
                    {
                        let _ = hub.halt(Some(&sid), "helper_not_ready").await;
                    }
                } else if frame["event"] == "takeover" {
                    // ADR-061: a category only. The hub decides: only an armed live session with the setting on halts.
                    if let (Some(sid), Some(kind)) = (frame["session_id"].as_str(), frame["kind"].as_str()) {
                        let _ = hub.takeover(sid, kind).await;
                    }
                } else if frame["event"] == "halt" {
                    if let Some(sid) = frame["session_id"].as_str() {
                        let _ = hub.halt(Some(sid), "native_halt").await;
                    }
                } else if let Some(id) = frame["id"].as_str() && let Some(reply) = pending.remove(id) {
                    let _ = reply.send(frame);
                }
            },
            request = requests.recv(), if ready => {
                let Some(mut request) = request else { break; };
                if pending.len() >= 16 && !request.reply.is_closed() {
                    let _ = request.reply.send(json!({"ok": false, "code": "busy"}));
                    continue;
                }
                next += 1;
                let id = format!("r{next}");
                request.command["id"] = id.clone().into();
                let line = format!("{}\n", request.command);
                if !matches!(timeout(Duration::from_millis(250), input.write_all(line.as_bytes())).await, Ok(Ok(()))) { break; }
                if !request.reply.is_closed() { pending.insert(id, request.reply); } // a nowait command awaits nothing
            },
            _ = tick.tick() => {
                pending.retain(|_, tx| !tx.is_closed());
                if last.elapsed() > Duration::from_secs(3) { break; }
                if ready {
                    if let Some((sid, reason)) = hub.helper_expiry() {
                        let _ = hub.halt(Some(&sid), reason).await;
                    }
                    // The lease is renewed only by the host process, never by page JavaScript.
                    let cmd = if hub.helper_lease().is_some() { "heartbeat" } else { "disarm" };
                    let line = format!("{{\"id\":\"lease\",\"cmd\":\"{cmd}\"}}\n");
                    if !matches!(timeout(Duration::from_millis(250), input.write_all(line.as_bytes())).await, Ok(Ok(()))) { break; }
                }
            }
        }
    }

    screen.offline();
    let _ = hub.halt(None, "helper_lost").await;
    let _ = timeout(Duration::from_millis(250), input.write_all(b"{\"id\":\"quit\",\"cmd\":\"quit\"}\n")).await;
    drop(input);
    if timeout(Duration::from_secs(2), child.wait()).await.is_err() {
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
}
