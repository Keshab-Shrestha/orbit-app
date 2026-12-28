//! The native key helper (`orbit-keys`): start it, keep it running, and connect it to the proxy's `NativeHub`.
//!
//! The helper speaks line JSON on stdio (see `mac-helpers/orbit-keys/README.md`). The browser speaks `/__orbit/native`
//! (see `orbit_proxy::native`). This module translates between the two, and holds the last `configure` so a restarted
//! helper gets it again. The helper is optional: with no binary, `native` stays false and the app works as before.
//! Text for `insert` passes through here and is never logged.
use orbit_proxy::{native::NativeHub, sidecar::signal_group};
use serde_json::{Value, json};
use std::{
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    process::Stdio,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, Command},
    sync::watch,
    time::{sleep, timeout},
};

const HELPER_NAME: &str = "orbit-keys";
const PROTOCOL_VERSION: i64 = 1;
const STABLE_AFTER: Duration = Duration::from_secs(60);
const QUIT_GRACE: Duration = Duration::from_secs(2);

/// `ORBIT_KEYS_BIN` (dev), else `orbit-keys` next to the app binary (`Contents/MacOS` in the bundle).
/// In headless smoke mode only `ORBIT_KEYS_BIN` counts: the smoke test never starts the real helper.
pub fn helper_path() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("ORBIT_KEYS_BIN").filter(|p| !p.is_empty()).map(PathBuf::from) {
        return p.is_file().then_some(p);
    }
    if std::env::var_os("ORBIT_HEADLESS_SMOKE").is_some_and(|v| v == "1") {
        return None;
    }
    let beside = std::env::current_exe().ok()?.canonicalize().ok()?.parent()?.join(HELPER_NAME);
    beside.is_file().then_some(beside)
}

/// What a helper line means for the page.
#[derive(Debug, PartialEq)]
pub enum FromHelper {
    Ready { version: i64 },
    Frame(Value),
    Ignore,
}

const MAX_PRESSED_KEYS: usize = 8;
const MAX_KEY_NAME_CHARS: usize = 16;
/// A tap sequence counts 0 (a new token) to 6 taps (ADR-041).
const MAX_TAP_COUNT: i64 = 6;

/// True when the `keys` of a `capturePressed` event is a short list of short strings.
fn pressed_keys_ok(keys: &Value) -> bool {
    keys.as_array().is_some_and(|list| {
        list.len() <= MAX_PRESSED_KEYS
            && list.iter().all(|k| k.as_str().is_some_and(|s| !s.is_empty() && s.chars().count() <= MAX_KEY_NAME_CHARS))
    })
}

/// Helper event -> web frame. Unknown or incomplete events are ignored.
pub fn from_helper(line: &str) -> FromHelper {
    let Ok(v) = serde_json::from_str::<Value>(line) else { return FromHelper::Ignore };
    let get = |k: &str| v.get(k).cloned().unwrap_or(Value::Null);
    match v["event"].as_str() {
        Some("ready") => FromHelper::Ready { version: v["version"].as_i64().unwrap_or(0) },
        Some("hold") if v["id"].is_string() && v["phase"].is_string() => {
            FromHelper::Frame(json!({"type": "hold", "id": get("id"), "phase": get("phase"), "at": get("at")}))
        }
        Some("captured") if v["chord"].as_str().is_some_and(|c| !c.is_empty() && c.chars().count() <= 64) => {
            FromHelper::Frame(json!({"type": "captured", "chord": get("chord")}))
        }
        Some("captureCancelled") => FromHelper::Frame(json!({"type": "captureCancelled"})),
        Some("captureReady") => FromHelper::Frame(json!({"type": "captureReady"})),
        // Live echo of the keys held during a capture (ADR-039): a short list of short words, or it is dropped.
        Some("capturePressed") if pressed_keys_ok(&v["keys"]) => {
            FromHelper::Frame(json!({"type": "capturePressed", "keys": get("keys")}))
        }
        // A tap completed during a capture (ADR-041): a small count and a short token name, or it is dropped.
        Some("captureTap")
            if v["count"].as_i64().is_some_and(|n| (0..=MAX_TAP_COUNT).contains(&n))
                && v["token"].as_str().is_some_and(|t| !t.is_empty() && t.chars().count() <= MAX_KEY_NAME_CHARS) =>
        {
            FromHelper::Frame(json!({"type": "captureTap", "count": get("count"), "token": get("token")}))
        }
        // `swallow` is true when the helper can stop the keys of an active chord from typing (active tap).
        Some("permissions") => FromHelper::Frame(json!({
            "type": "status", "native": true,
            "permissions": {"inputMonitoring": v["inputMonitoring"] == true, "accessibility": v["accessibility"] == true, "swallow": v["swallow"] == true},
        })),
        Some("inserted") if v["id"].is_string() => FromHelper::Frame(json!({
            "type": "inserted", "id": get("id"), "ok": v["ok"] == true, "method": get("method"), "reason": get("reason"),
        })),
        Some("error") => FromHelper::Frame(json!({"type": "error", "code": get("code"), "message": get("message")})),
        _ => FromHelper::Ignore,
    }
}

/// Web command (already checked by the hub) -> helper line.
pub fn to_helper(command: &Value) -> Option<String> {
    let cmd = match command["type"].as_str()? {
        "configure" => {
            let mut c = json!({"cmd": "configure", "enabled": command["enabled"] == true});
            for key in ["dictate", "talk"] {
                if command[key].is_string() {
                    c[key] = command[key].clone();
                }
            }
            c
        }
        "insert" => json!({"cmd": "insert", "id": command["id"], "text": command["text"]}),
        "permissions" => json!({"cmd": "permissions"}),
        "requestPermissions" => json!({"cmd": "requestPermissions"}),
        // `mode` (ADR-041) is optional: only the three known words go through, anything else is dropped (the helper uses auto).
        "captureChord" => match command["mode"].as_str().filter(|m| matches!(*m, "auto" | "hold" | "tap")) {
            Some(mode) => json!({"cmd": "captureChord", "mode": mode}),
            None => json!({"cmd": "captureChord"}),
        },
        "cancelCapture" => json!({"cmd": "cancelCapture"}),
        "indicate" => json!({"cmd": "indicate", "phase": command["phase"]}),
        _ => return None,
    };
    Some(format!("{cmd}\n"))
}

#[derive(Clone, Copy)]
pub struct Backoff {
    pub min: Duration,
    pub max: Duration,
}

pub const DEFAULT_BACKOFF: Backoff = Backoff { min: Duration::from_secs(1), max: Duration::from_secs(30) };

/// The running supervisor. Call [`Bridge::shutdown`] on every exit path.
pub struct Bridge {
    stop: watch::Sender<bool>,
    task: tokio::task::JoinHandle<()>,
}

impl Bridge {
    pub fn start(hub: NativeHub, bin: PathBuf, log: PathBuf, backoff: Backoff) -> Self {
        let (stop, stopped) = watch::channel(false);
        let task = tokio::spawn(supervise(hub, bin, log, backoff, stopped));
        Self { stop, task }
    }

    /// Ask the helper to quit, then kill its process group. Returns when it is gone.
    pub async fn shutdown(self) {
        let _ = self.stop.send(true);
        let _ = self.task.await;
    }
}

enum Run {
    Stopped,
    Exited(String),
}

async fn supervise(hub: NativeHub, bin: PathBuf, log: PathBuf, backoff: Backoff, mut stopped: watch::Receiver<bool>) {
    let mut wait = backoff.min;
    let mut last_config: Option<Value> = None;
    loop {
        let started = Instant::now();
        match run_once(&hub, &bin, &log, &mut last_config, &mut stopped).await {
            Run::Stopped => break,
            Run::Exited(why) => tracing::warn!(%why, "key helper stopped, restarting"),
        }
        hub.detach();
        if started.elapsed() >= STABLE_AFTER {
            wait = backoff.min;
        }
        tokio::select! {
            () = sleep(wait) => {}
            _ = stopped.changed() => break,
        }
        wait = (wait * 2).min(backoff.max);
    }
    hub.detach();
}

fn open_log(path: &Path) -> Stdio {
    std::fs::OpenOptions::new().create(true).append(true).mode(0o600).open(path).map_or_else(|_| Stdio::null(), Stdio::from)
}

async fn run_once(hub: &NativeHub, bin: &Path, log: &Path, last_config: &mut Option<Value>, stopped: &mut watch::Receiver<bool>) -> Run {
    let spawned = Command::new(bin)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(open_log(log))
        .process_group(0)
        .kill_on_drop(true)
        .spawn();
    let mut child = match spawned {
        Ok(c) => c,
        Err(err) => return Run::Exited(format!("cannot start: {}", err.kind())),
    };
    let (Some(pid), Some(mut stdin), Some(stdout)) = (child.id(), child.stdin.take(), child.stdout.take()) else {
        return Run::Exited("no pipes".into());
    };
    let mut lines = BufReader::new(stdout).lines();
    let mut commands: Option<tokio::sync::mpsc::Receiver<Value>> = None;
    let outcome = loop {
        tokio::select! {
            _ = stopped.changed() => break Run::Stopped,
            status = child.wait() => break Run::Exited(format!("exit {status:?}")),
            line = lines.next_line() => match line {
                Ok(Some(line)) => match from_helper(&line) {
                    FromHelper::Ready { version } if version == PROTOCOL_VERSION => {
                        commands = Some(hub.attach());
                        if let Some(cfg) = last_config.as_ref() {
                            let _ = send(&mut stdin, cfg).await;
                        }
                        let _ = send(&mut stdin, &json!({"type": "permissions"})).await;
                    }
                    FromHelper::Ready { .. } => break Run::Exited("protocol version mismatch".into()),
                    FromHelper::Frame(frame) => hub.publish(frame),
                    FromHelper::Ignore => {}
                },
                Ok(None) | Err(_) => break Run::Exited("stdout closed".into()),
            },
            cmd = async { match commands.as_mut() { Some(c) => c.recv().await, None => std::future::pending().await } } => match cmd {
                Some(cmd) => {
                    if cmd["type"] == "configure" {
                        *last_config = Some(cmd.clone());
                    }
                    if send(&mut stdin, &cmd).await.is_err() {
                        break Run::Exited("stdin closed".into());
                    }
                }
                None => commands = None, // a newer attach replaced this receiver
            },
        }
    };
    stop_child(&mut child, &mut stdin, pid).await;
    outcome
}

async fn send(stdin: &mut ChildStdin, command: &Value) -> std::io::Result<()> {
    match to_helper(command) {
        Some(line) => stdin.write_all(line.as_bytes()).await,
        None => Ok(()),
    }
}

/// `quit` first, so the helper removes its tap; then SIGTERM, then SIGKILL for the process group.
async fn stop_child(child: &mut Child, stdin: &mut ChildStdin, pid: u32) {
    let _ = stdin.write_all(b"{\"cmd\":\"quit\"}\n").await;
    let _ = stdin.shutdown().await;
    if timeout(QUIT_GRACE, child.wait()).await.is_err() {
        signal_group(pid, "TERM").await;
        if timeout(QUIT_GRACE, child.wait()).await.is_err() {
            let _ = child.kill().await;
        }
    }
    signal_group(pid, "KILL").await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn helper_events_become_web_frames() {
        assert_eq!(from_helper(r#"{"event":"ready","version":1}"#), FromHelper::Ready { version: 1 });
        assert_eq!(
            from_helper(r#"{"event":"hold","id":"talk","phase":"down","at":5}"#),
            FromHelper::Frame(json!({"type": "hold", "id": "talk", "phase": "down", "at": 5}))
        );
        assert_eq!(
            from_helper(r#"{"event":"permissions","inputMonitoring":true,"accessibility":false}"#),
            FromHelper::Frame(json!({"type": "status", "native": true, "permissions": {"inputMonitoring": true, "accessibility": false, "swallow": false}}))
        );
        assert_eq!(
            from_helper(r#"{"event":"permissions","inputMonitoring":true,"accessibility":true,"swallow":true}"#),
            FromHelper::Frame(json!({"type": "status", "native": true, "permissions": {"inputMonitoring": true, "accessibility": true, "swallow": true}}))
        );
        assert_eq!(
            from_helper(r#"{"event":"captureTap","count":3,"token":"rightOpt"}"#),
            FromHelper::Frame(json!({"type": "captureTap", "count": 3, "token": "rightOpt"}))
        );
        for bad in [r#"{"event":"captureTap","count":7,"token":"x"}"#, r#"{"event":"captureTap","count":-1,"token":"x"}"#,
            r#"{"event":"captureTap","count":2,"token":""}"#, r#"{"event":"captureTap","count":2,"token":"seventeen-chars-xx"}"#,
            r#"{"event":"captureTap","count":"2","token":"x"}"#, r#"{"event":"captureTap","token":"x"}"#] {
            assert_eq!(from_helper(bad), FromHelper::Ignore, "{bad}");
        }
        assert_eq!(from_helper(r#"{"event":"captureTap","count":0,"token":"fn"}"#), FromHelper::Frame(json!({"type": "captureTap", "count": 0, "token": "fn"})));
        assert_eq!(
            from_helper(r#"{"event":"inserted","id":"r","ok":false,"method":"clipboard","reason":"secure_field"}"#),
            FromHelper::Frame(json!({"type": "inserted", "id": "r", "ok": false, "method": "clipboard", "reason": "secure_field"}))
        );
        assert_eq!(
            from_helper(r#"{"event":"captured","chord":"rightOpt+rightCmd"}"#),
            FromHelper::Frame(json!({"type": "captured", "chord": "rightOpt+rightCmd"}))
        );
        assert_eq!(from_helper(r#"{"event":"captureReady"}"#), FromHelper::Frame(json!({"type": "captureReady"})));
        assert_eq!(
            from_helper(r#"{"event":"capturePressed","keys":["rightOpt","rightCmd"]}"#),
            FromHelper::Frame(json!({"type": "capturePressed", "keys": ["rightOpt", "rightCmd"]}))
        );
        assert_eq!(from_helper(r#"{"event":"capturePressed","keys":[]}"#), FromHelper::Frame(json!({"type": "capturePressed", "keys": []})));
        for bad in [r#"{"event":"capturePressed"}"#, r#"{"event":"capturePressed","keys":"x"}"#, r#"{"event":"capturePressed","keys":[1]}"#,
            r#"{"event":"capturePressed","keys":["a","b","c","d","e","f","g","h","i"]}"#] {
            assert_eq!(from_helper(bad), FromHelper::Ignore, "{bad}");
        }
        assert_eq!(from_helper(r#"{"event":"captureCancelled"}"#), FromHelper::Frame(json!({"type": "captureCancelled"})));
        assert_eq!(from_helper(r#"{"event":"captured","chord":""}"#), FromHelper::Ignore);
        assert_eq!(from_helper(r#"{"event":"error","code":"x","message":"y"}"#), FromHelper::Frame(json!({"type": "error", "code": "x", "message": "y"})));
        for ignored in ["junk", r#"{"event":"hold"}"#, r#"{"event":"boom"}"#, r#"{"event":"inserted"}"#] {
            assert_eq!(from_helper(ignored), FromHelper::Ignore, "{ignored}");
        }
    }

    #[test]
    fn web_commands_become_helper_lines() {
        let line = to_helper(&json!({"type": "configure", "enabled": true, "dictate": "fn"})).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&line).unwrap(), json!({"cmd": "configure", "enabled": true, "dictate": "fn"}));
        assert!(line.ends_with('\n') && line.matches('\n').count() == 1);
        let ins = to_helper(&json!({"type": "insert", "id": "a", "text": "line1\nline2"})).unwrap();
        assert_eq!(ins.matches('\n').count(), 1, "a newline in the text is escaped");
        assert_eq!(to_helper(&json!({"type": "requestPermissions"})).unwrap(), "{\"cmd\":\"requestPermissions\"}\n");
        assert_eq!(to_helper(&json!({"type": "captureChord"})).unwrap(), "{\"cmd\":\"captureChord\"}\n");
        assert_eq!(to_helper(&json!({"type": "captureChord", "mode": "tap"})).unwrap(), "{\"cmd\":\"captureChord\",\"mode\":\"tap\"}\n");
        assert_eq!(to_helper(&json!({"type": "captureChord", "mode": "evil"})).unwrap(), "{\"cmd\":\"captureChord\"}\n");
        assert_eq!(to_helper(&json!({"type": "cancelCapture"})).unwrap(), "{\"cmd\":\"cancelCapture\"}\n");
        assert_eq!(to_helper(&json!({"type": "indicate", "phase": "copied"})).unwrap(), "{\"cmd\":\"indicate\",\"phase\":\"copied\"}\n");
        assert!(to_helper(&json!({"type": "boom"})).is_none());
    }

    fn temp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("orbit-native-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// A fake helper in sh. It logs every line it gets, answers like the real one, and on its first run
    /// exits when it receives `configure` (a crash), to test the restart and the replay.
    fn fake_helper(dir: &Path) -> PathBuf {
        let script = format!(
            r#"#!/bin/sh
D='{d}'
echo $$ >> "$D/pids"
echo '{{"event":"ready","version":1}}'
echo '{{"event":"permissions","inputMonitoring":true,"accessibility":false}}'
while IFS= read -r line; do
  echo "$line" >> "$D/received"
  case "$line" in
    *'"cmd":"configure"'*)
      echo '{{"event":"hold","id":"talk","phase":"down","at":1}}'
      if [ ! -f "$D/crashed" ]; then touch "$D/crashed"; exit 1; fi ;;
    *'"cmd":"insert"'*)
      id=$(echo "$line" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
      echo '{{"event":"inserted","id":"'"$id"'","ok":true,"method":"paste","reason":null}}' ;;
    *'"cmd":"quit"'*) exit 0 ;;
  esac
done
"#,
            d = dir.display()
        );
        let bin = dir.join("fake-keys");
        std::fs::write(&bin, script).unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        bin
    }

    async fn frame(rx: &mut tokio::sync::mpsc::Receiver<String>) -> Value {
        let text = timeout(Duration::from_secs(10), rx.recv()).await.expect("timeout").expect("closed");
        serde_json::from_str(&text).unwrap()
    }

    async fn frame_where(rx: &mut tokio::sync::mpsc::Receiver<String>, want: impl Fn(&Value) -> bool) -> Value {
        loop {
            let f = frame(rx).await;
            if want(&f) {
                return f;
            }
        }
    }

    #[tokio::test]
    async fn bridge_round_trip_restart_replay_and_clean_stop() {
        let dir = temp_dir("bridge");
        let bin = fake_helper(&dir);
        let hub = NativeHub::new();
        let (id, mut rx) = hub.register_client();
        let bridge = Bridge::start(hub.clone(), bin, dir.join("keys.log"), Backoff { min: Duration::from_millis(50), max: Duration::from_millis(200) });
        let mut limiter = orbit_proxy::native::Limiter::default();

        frame_where(&mut rx, |f| f["native"] == true && f["permissions"]["inputMonitoring"] == true).await;
        hub.client_message(id, r#"{"type":"insert","id":"r1","text":"hello"}"#, &mut limiter);
        let done = frame_where(&mut rx, |f| f["type"] == "inserted").await;
        assert_eq!((done["id"].as_str(), done["ok"].as_bool(), done["method"].as_str()), (Some("r1"), Some(true), Some("paste")));

        // configure: the first helper relays a hold and then crashes; the bridge restarts it and replays the configure.
        hub.client_message(id, r#"{"type":"configure","dictate":"fn","talk":"ctrl+opt","enabled":true}"#, &mut limiter);
        frame_where(&mut rx, |f| f["type"] == "hold" && f["phase"] == "down").await;
        frame_where(&mut rx, |f| f["type"] == "status" && f["native"] == false).await;
        frame_where(&mut rx, |f| f["type"] == "status" && f["native"] == true).await;
        let replayed = loop {
            let log = std::fs::read_to_string(dir.join("received")).unwrap_or_default();
            if log.matches("\"cmd\":\"configure\"").count() >= 2 {
                break log;
            }
            sleep(Duration::from_millis(20)).await;
        };
        assert!(replayed.contains("\"dictate\":\"fn\""));

        bridge.shutdown().await;
        assert!(!hub.is_attached());
        for pid in std::fs::read_to_string(dir.join("pids")).unwrap().lines() {
            let alive = std::process::Command::new("kill").args(["-0", pid]).stderr(Stdio::null()).status().unwrap().success();
            assert!(!alive, "helper {pid} still runs");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_missing_binary_keeps_native_false_and_stops_cleanly() {
        let dir = temp_dir("missing");
        let hub = NativeHub::new();
        let (_id, mut rx) = hub.register_client();
        assert_eq!(frame(&mut rx).await["native"], false);
        let bridge = Bridge::start(hub.clone(), dir.join("nope"), dir.join("keys.log"), Backoff { min: Duration::from_millis(20), max: Duration::from_millis(40) });
        sleep(Duration::from_millis(150)).await;
        assert!(!hub.is_attached());
        bridge.shutdown().await;
        let _ = std::fs::remove_dir_all(&dir);
    }
}
