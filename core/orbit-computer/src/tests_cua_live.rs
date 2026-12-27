//! Live client and `CuaDriver` tests. They use `tests/fixtures/fake_mcp_live.sh`, never the real driver, and send no input.
use crate::action::Action;
use crate::cua_driver::CuaDriver;
use crate::cua_live::{LiveClient, LiveError};
use crate::cua_warm::WarmPool;
use crate::driver::{AppInfo, Cancel, Driver, DriverError, Effect, Target};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

static COUNTER: AtomicU32 = AtomicU32::new(0);

struct Fixture {
    dir: PathBuf,
}

impl Fixture {
    fn new(mode: &str) -> Self {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!("orbit-live-fixture-{}-{n}", std::process::id()));
        std::fs::create_dir_all(dir.join("home")).unwrap();
        let src = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake_mcp_live.sh");
        std::fs::copy(src, dir.join("fake_mcp_live.sh")).unwrap();
        std::fs::write(dir.join("mode"), mode).unwrap();
        Self { dir }
    }
    fn bin(&self) -> PathBuf {
        self.dir.join("fake_mcp_live.sh")
    }
    fn home(&self) -> PathBuf {
        self.dir.join("home")
    }
    fn tool_calls(&self) -> Vec<(String, Value)> {
        let text = std::fs::read_to_string(self.dir.join("calls.log")).unwrap_or_default();
        text.lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|c| c["method"] == "tools/call")
            .map(|c| (c["params"]["name"].as_str().unwrap().to_owned(), c["params"]["arguments"].clone()))
            .collect()
    }
    fn pid(&self) -> String {
        std::fs::read_to_string(self.dir.join("pid")).unwrap().trim().to_owned()
    }
    fn pool(&self, idle: Duration) -> WarmPool {
        WarmPool::with_timings(&self.bin(), &self.home(), idle, LONG)
    }
    fn telemetry_runs(&self) -> usize {
        std::fs::read_to_string(self.dir.join("telemetry.log")).map(|t| t.lines().count()).unwrap_or(0)
    }
    fn driver(&self, timeout: Duration) -> CuaDriver {
        let client = LiveClient::start_with(&self.bin(), &self.home(), timeout).expect("start");
        CuaDriver::new(client, Box::new(|_| Some(app())))
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn app() -> AppInfo {
    AppInfo { bundle_id: Some("org.example.orbit.screenfixture".into()), name: "Fixture".into(), pid: 42 }
}

fn target() -> Target {
    Target { app: app(), window_id: Some(8) }
}

fn process_alive(pid: &str) -> bool {
    std::process::Command::new("/bin/kill").args(["-0", pid]).stderr(std::process::Stdio::null()).status().is_ok_and(|s| s.success())
}

fn wait_dead(pid: &str) -> bool {
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(3) {
        if !process_alive(pid) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    false
}

fn looked(f: &Fixture, timeout: Duration) -> CuaDriver {
    let mut d = f.driver(timeout);
    d.look(&app(), &Cancel::default()).expect("look");
    d
}

const LONG: Duration = Duration::from_secs(10);

#[test]
fn look_reads_the_best_window_the_tokens_and_the_focus() {
    let f = Fixture::new("ok");
    let mut d = f.driver(LONG);
    let snap = d.look(&app(), &Cancel::default()).unwrap();
    assert_eq!(snap.window_id, 8, "highest z_index of the layer 0 windows of pid 42");
    assert_eq!(snap.elements.len(), 3);
    assert_eq!(snap.focused, Some(2));
    assert_eq!(
        f.tool_calls(),
        [
            ("list_windows".to_owned(), json!({ "pid": 42 })),
            ("get_window_state".to_owned(), json!({ "pid": 42, "window_id": 8, "tree_format": "both", "include_screenshot": false, "max_elements": 2000, "max_depth": 60, "timeout_ms": 5000 })),
        ]
    );
}

#[test]
fn the_driver_sees_only_the_scrubbed_environment() {
    let f = Fixture::new("ok");
    let _d = f.driver(LONG);
    let env = std::fs::read_to_string(f.dir.join("env.log")).unwrap();
    assert!(env.contains(&format!("HOME={}", f.home().display())));
    assert!(env.contains("CUA_TELEMETRY_ENABLED=0"));
    for banned in ["USER=", "LOGNAME=", "SHELL=", "TMPDIR=", "SSH_", "ANTHROPIC", "OPENAI"] {
        assert!(!env.contains(banned), "{banned}");
    }
}

#[test]
fn click_type_key_scroll_and_set_value_send_exact_arguments() {
    let f = Fixture::new("ok");
    let mut d = looked(&f, LONG);
    let c = Cancel::default();
    let t = target();
    for a in [
        Action::Click { element: 1 },
        Action::Type { element: Some(2), text: "hi".into() },
        Action::Key { keys: vec!["cmd".into(), "a".into()] },
        Action::Scroll { element: None, dy: 4 },
        Action::SetValue { element: 2, value: "v".into() },
    ] {
        assert_eq!(d.act(&t, &a, &c), Ok(Effect::Confirmed));
    }
    let calls = f.tool_calls();
    let base = |extra: Value| {
        let mut v = json!({ "pid": 42, "window_id": 8 });
        v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        v
    };
    assert_eq!(calls[2], ("click".into(), base(json!({ "element_token": "s0000002a:1" }))));
    assert_eq!(calls[3], ("type_text".into(), base(json!({ "text": "hi", "element_token": "s0000002a:2" }))));
    assert_eq!(calls[4], ("press_key".into(), base(json!({ "key": "a", "modifiers": ["cmd"], "element_token": "s0000002a:2" }))));
    assert_eq!(calls[5], ("scroll".into(), base(json!({ "direction": "down", "amount": 4, "by": "line", "element_token": "s0000002a:2" }))));
    assert_eq!(calls[6], ("set_value".into(), base(json!({ "value": "v", "element_token": "s0000002a:2" }))));
    assert_eq!(calls.len(), 7);
}

#[test]
fn an_action_that_cannot_be_built_is_refused_with_no_call() {
    let f = Fixture::new("ok");
    let mut d = f.driver(LONG);
    // No look yet: no snapshot, so no token.
    assert_eq!(d.act(&target(), &Action::Click { element: 1 }, &Cancel::default()), Ok(Effect::Refused));
    d.look(&app(), &Cancel::default()).unwrap();
    // Element 3 has an invalid token. Element 9 does not exist. A wrong window is refused.
    for a in [Action::Click { element: 3 }, Action::Click { element: 9 }, Action::Open { app: "/Applications/X.app".into() }] {
        assert_eq!(d.act(&target(), &a, &Cancel::default()), Ok(Effect::Refused));
    }
    assert_eq!(d.act(&Target { app: app(), window_id: Some(99) }, &Action::Click { element: 1 }, &Cancel::default()), Ok(Effect::Refused));
    assert_eq!(f.tool_calls().len(), 2, "only the look calls reached the driver");
}

#[test]
fn a_tool_outside_the_allowlist_is_refused_before_any_io() {
    let f = Fixture::new("ok");
    let mut client = LiveClient::start_with(&f.bin(), &f.home(), LONG).unwrap();
    for name in ["kill_app", "run_script", "check_permissions", "hotkey", "", "Click"] {
        assert!(matches!(client.call_by_name(name, json!({}), &Cancel::default()), Err(LiveError::NotAllowed(_))), "{name}");
    }
    assert!(f.tool_calls().is_empty());
    assert!(client.call_by_name("list_windows", json!({ "pid": 42 }), &Cancel::default()).is_ok());
    assert_eq!(f.tool_calls().len(), 1);
}

#[test]
fn effects_map_from_the_driver_answer() {
    let f = Fixture::new("rpcerror");
    let mut d = looked(&f, LONG);
    assert_eq!(d.act(&target(), &Action::Click { element: 1 }, &Cancel::default()), Ok(Effect::Refused));
    let f = Fixture::new("noeffect");
    let mut d = looked(&f, LONG);
    assert_eq!(d.act(&target(), &Action::Click { element: 1 }, &Cancel::default()), Ok(Effect::Unverifiable), "no evidence is never confirmed");
}

#[test]
fn a_timeout_kills_the_driver_and_the_call_is_never_replayed() {
    let f = Fixture::new("hang");
    let mut d = looked(&f, Duration::from_millis(500));
    let g = d.generation();
    let start = Instant::now();
    assert_eq!(d.act(&target(), &Action::Click { element: 1 }, &Cancel::default()), Err(DriverError::Timeout));
    assert!(start.elapsed() < Duration::from_secs(5));
    assert!(wait_dead(&f.pid()), "the driver process is gone");
    assert!(!d.is_alive());
    assert!(d.generation() > g, "old snapshots are stale");
    assert_eq!(d.act(&target(), &Action::Click { element: 1 }, &Cancel::default()), Ok(Effect::Refused), "no snapshot after the failure");
    assert_eq!(d.look(&app(), &Cancel::default()), Err(DriverError::Crash));
    assert_eq!(f.tool_calls().iter().filter(|(n, _)| n == "click").count(), 1, "the click was sent once");
}

#[test]
fn a_crash_is_an_unknown_outcome_and_the_call_is_never_replayed() {
    let f = Fixture::new("crash");
    let mut d = looked(&f, LONG);
    assert_eq!(d.act(&target(), &Action::Click { element: 1 }, &Cancel::default()), Err(DriverError::Crash));
    assert!(!d.is_alive());
    assert_eq!(d.look(&app(), &Cancel::default()), Err(DriverError::Crash));
    assert_eq!(f.tool_calls().iter().filter(|(n, _)| n == "click").count(), 1);
}

#[test]
fn a_line_over_one_mib_ends_the_call_as_a_crash() {
    let f = Fixture::new("big");
    let mut d = looked(&f, LONG);
    assert_eq!(d.act(&target(), &Action::Click { element: 1 }, &Cancel::default()), Err(DriverError::Crash));
    assert!(wait_dead(&f.pid()));
}

#[test]
fn cancel_kills_the_driver_at_once() {
    let f = Fixture::new("hang");
    let mut d = looked(&f, Duration::from_secs(30));
    let cancel = Cancel::default();
    let c2 = cancel.clone();
    let t = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(200));
        c2.set();
    });
    let start = Instant::now();
    assert_eq!(d.act(&target(), &Action::Click { element: 1 }, &cancel), Err(DriverError::Cancelled));
    assert!(start.elapsed() < Duration::from_secs(3), "far below the 30 s call limit");
    t.join().unwrap();
    assert!(wait_dead(&f.pid()));
}

#[test]
fn a_set_cancel_sends_nothing() {
    let f = Fixture::new("ok");
    let mut d = looked(&f, LONG);
    let cancel = Cancel::default();
    cancel.set();
    assert_eq!(d.act(&target(), &Action::Click { element: 1 }, &cancel), Err(DriverError::Cancelled));
    assert_eq!(f.tool_calls().iter().filter(|(n, _)| n == "click").count(), 0);
    assert!(wait_dead(&f.pid()));
}

#[test]
fn dropping_the_driver_kills_the_child() {
    let f = Fixture::new("ok");
    let d = f.driver(LONG);
    let pid = f.pid();
    assert!(process_alive(&pid));
    drop(d);
    assert!(wait_dead(&pid));
}

#[test]
fn a_missing_binary_is_an_explicit_error() {
    let f = Fixture::new("ok");
    assert!(matches!(LiveClient::start_with(&f.dir.join("nope"), &f.home(), LONG), Err(LiveError::Env(_))));
}

/// Look once, run one input, and return the effect plus the tool names that reached the driver.
fn one_input(mode: &str, action: Action) -> (Effect, Vec<String>) {
    let f = Fixture::new(mode);
    let mut d = looked(&f, LONG);
    let effect = d.act(&target(), &action, &Cancel::default()).unwrap();
    (effect, f.tool_calls().into_iter().map(|(n, _)| n).collect())
}

fn type_hi() -> Action {
    Action::Type { element: Some(2), text: "hi".into() }
}

#[test]
fn typed_text_found_in_the_field_is_confirmed_by_a_read_back() {
    let (effect, calls) = one_input("rb_hi", type_hi());
    assert_eq!(effect, Effect::Confirmed);
    assert_eq!(calls, ["list_windows", "get_window_state", "type_text", "get_window_state"], "the read-back is one more look");
    assert_eq!(one_input("rb_hi", Action::SetValue { element: 2, value: "hi".into() }).0, Effect::Confirmed);
}

#[test]
fn an_unchanged_field_is_a_suspected_noop_and_a_wrong_text_stays_unverifiable() {
    assert_eq!(one_input("rb_same", type_hi()).0, Effect::SuspectedNoop);
    assert_eq!(one_input("rb_same", Action::SetValue { element: 2, value: "v".into() }).0, Effect::SuspectedNoop);
    // The field changed but not to the typed text: no claim either way.
    assert_eq!(one_input("rb_hi", Action::Type { element: Some(2), text: "other".into() }).0, Effect::Unverifiable);
    assert_eq!(one_input("rb_hi", Action::SetValue { element: 2, value: "v".into() }).0, Effect::Unverifiable);
}

#[test]
fn an_unreadable_value_or_a_moved_element_list_stays_unverifiable() {
    assert_eq!(one_input("rb_novalue", type_hi()).0, Effect::Unverifiable);
    let f = Fixture::new("rb_shift");
    let mut d = looked(&f, LONG);
    assert_eq!(d.act(&target(), &type_hi(), &Cancel::default()), Ok(Effect::Unverifiable));
    // The list moved, so the old tokens are dropped: a blind input is refused until look_window consumes the read-back snapshot.
    assert_eq!(d.act(&target(), &Action::Click { element: 1 }, &Cancel::default()), Ok(Effect::Refused));
    let snap = d.look_window(&app(), 8, &Cancel::default()).unwrap();
    assert_eq!(snap.window_id, 8);
    assert_eq!(
        f.tool_calls().iter().filter(|(n, _)| n == "get_window_state").count(),
        2,
        "look_window reuses the read_back scrape instead of firing a 3rd get_window_state"
    );
    assert_eq!(d.act(&target(), &Action::Click { element: 1 }, &Cancel::default()), Ok(Effect::Unverifiable));
}

#[test]
fn a_click_and_a_driver_confirmed_input_get_no_read_back() {
    assert_eq!(one_input("rb_hi", Action::Click { element: 1 }), (Effect::Unverifiable, vec!["list_windows".into(), "get_window_state".into(), "click".into()]));
    let (effect, calls) = one_input("ok", type_hi());
    assert_eq!((effect, calls.len()), (Effect::Confirmed, 3), "the driver word is trusted and no extra look runs");
}

#[test]
fn open_launches_by_bundle_id_or_name_and_confirms_only_with_a_pid() {
    let f = Fixture::new("ok");
    let mut d = f.driver(LONG);
    let none = Target { app: AppInfo { pid: 0, bundle_id: None, name: "Brave Browser".into() }, window_id: None };
    assert_eq!(d.act(&none, &Action::Open { app: "Brave Browser".into() }, &Cancel::default()), Ok(Effect::Confirmed));
    // A running app has a resolved bundle id: the driver gets the id, not the name.
    let running = Target { app: AppInfo { pid: 42, bundle_id: Some("com.apple.finder".into()), name: "Finder".into() }, window_id: None };
    assert_eq!(d.act(&running, &Action::Open { app: "Finder".into() }, &Cancel::default()), Ok(Effect::Confirmed));
    // A path never reaches the driver.
    assert_eq!(d.act(&none, &Action::Open { app: "/Applications/Brave.app".into() }, &Cancel::default()), Ok(Effect::Refused));
    // A launched app that is hard-blocked is refused.
    let blocked = Target { app: AppInfo { pid: 0, bundle_id: None, name: "x".into() }, window_id: None };
    assert_eq!(d.act(&blocked, &Action::Open { app: "com.apple.keychainaccess".into() }, &Cancel::default()), Ok(Effect::Refused));
    let mut expected = vec![
        ("launch_app".to_owned(), json!({ "name": "Brave Browser" })),
        ("launch_app".to_owned(), json!({ "bundle_id": "com.apple.finder" })),
    ];
    // ADR-067: Finder answered with no window, so Orbit asks once more with the owner's home folder.
    // `finder_window_call` makes no call for a home outside `/Users` (a Linux CI runner), so the test follows it.
    let finder_window = std::env::var("HOME").ok().and_then(|home| crate::cua_args::finder_window_call(&home));
    if let Some(call) = finder_window {
        expected.push(("launch_app".to_owned(), call.args().clone()));
    }
    expected.push(("launch_app".to_owned(), json!({ "bundle_id": "com.apple.keychainaccess" })));
    assert_eq!(f.tool_calls(), expected);
}

// ----- ADR-060 -----

#[test]
fn look_window_reads_one_window_with_one_call_and_no_list_windows() {
    let f = Fixture::new("ok");
    let mut d = looked(&f, LONG);
    let snap = d.look_window(&app(), 8, &Cancel::default()).unwrap();
    assert_eq!((snap.window_id, snap.elements.len()), (8, 3));
    let calls: Vec<String> = f.tool_calls().into_iter().map(|(n, _)| n).collect();
    assert_eq!(calls, ["list_windows", "get_window_state", "get_window_state"]);
}

#[test]
fn the_fresh_look_after_a_read_back_costs_no_extra_call() {
    let f = Fixture::new("rb_hi");
    let mut d = looked(&f, LONG);
    assert_eq!(d.act(&target(), &type_hi(), &Cancel::default()), Ok(Effect::Confirmed));
    let snap = d.look_window(&app(), 8, &Cancel::default()).unwrap();
    assert_eq!(snap.elements.len(), 3);
    let calls: Vec<String> = f.tool_calls().into_iter().map(|(n, _)| n).collect();
    assert_eq!(calls, ["list_windows", "get_window_state", "type_text", "get_window_state"], "the read-back answer is reused");
    // The reuse is single use: the next fresh look reads again.
    d.look_window(&app(), 8, &Cancel::default()).unwrap();
    assert_eq!(f.tool_calls().len(), 5);
}

#[test]
fn static_text_comes_from_the_markdown_tree_and_drops_secret_rows() {
    let f = Fixture::new("text");
    let mut d = f.driver(LONG);
    let snap = d.look(&app(), &Cancel::default()).unwrap();
    assert_eq!(snap.texts.iter().map(|t| (t.label.as_str(), t.value.as_str())).collect::<Vec<_>>(), [("Result", "84")]);
    assert_eq!(snap.elements.len(), 3, "the text row is not an element");
    // No markdown in the answer means no text rows and no failure.
    let f = Fixture::new("ok");
    assert!(f.driver(LONG).look(&app(), &Cancel::default()).unwrap().texts.is_empty());
}

#[test]
fn key_and_type_without_a_focused_element_go_by_pid() {
    let f = Fixture::new("nofocus");
    let mut d = f.driver(LONG);
    let snap = d.look(&app(), &Cancel::default()).unwrap();
    assert_eq!(snap.focused, None);
    assert_eq!(d.act(&target(), &Action::Key { keys: vec!["return".into()] }, &Cancel::default()), Ok(Effect::Confirmed));
    assert_eq!(d.act(&target(), &Action::Type { element: None, text: "hi".into() }, &Cancel::default()), Ok(Effect::Confirmed));
    let calls = f.tool_calls();
    assert_eq!(calls[2], ("press_key".into(), json!({ "key": "return", "modifiers": [], "pid": 42, "window_id": 8 })));
    assert_eq!(calls[3], ("type_text".into(), json!({ "text": "hi", "pid": 42, "window_id": 8 })));
}

#[test]
fn the_launch_answer_with_a_window_makes_the_app_ready_without_a_call() {
    let f = Fixture::new("launchwin");
    let mut d = f.driver(LONG);
    let none = Target { app: AppInfo { pid: 0, bundle_id: None, name: "Fixture".into() }, window_id: None };
    assert_eq!(d.act(&none, &Action::Open { app: "Fixture".into() }, &Cancel::default()), Ok(Effect::Confirmed));
    assert!(d.windows_ready(&app(), &Cancel::default()));
    assert_eq!(f.tool_calls().len(), 1, "no list_windows call");
    // Once only: the next check asks the driver.
    assert!(d.windows_ready(&app(), &Cancel::default()));
    assert_eq!(f.tool_calls().len(), 2);
    let g = Fixture::new("ok");
    let mut d = g.driver(LONG);
    assert!(d.windows_ready(&app(), &Cancel::default()), "list_windows shows the windows of pid 42");
}

// ----- ADR-060: the warm driver -----

fn pool_driver(p: &WarmPool) -> CuaDriver {
    CuaDriver::with_pool(p.clone(), Box::new(|_| Some(app())))
}

#[test]
fn the_warm_child_starts_lazily_once_and_serves_two_drivers() {
    let f = Fixture::new("ok");
    let pool = f.pool(Duration::from_secs(60));
    assert!(!pool.is_running(), "nothing starts until it is needed");
    let mut a = pool_driver(&pool);
    a.look(&app(), &Cancel::default()).unwrap();
    let pid = f.pid();
    assert!(pool.is_running());
    // A second session is a second driver on the same child.
    drop(a);
    let mut b = pool_driver(&pool);
    b.look(&app(), &Cancel::default()).unwrap();
    assert_eq!(f.pid(), pid, "the same child");
    assert!(process_alive(&pid));
    let inits = std::fs::read_to_string(f.dir.join("calls.log")).unwrap().lines().filter(|l| l.contains("\"initialize\"")).count();
    assert_eq!(inits, 1, "one handshake");
}

#[test]
fn the_telemetry_check_runs_once_for_each_driver_file_and_home() {
    let f = Fixture::new("ok");
    let pool = f.pool(Duration::from_secs(60));
    pool_driver(&pool).look(&app(), &Cancel::default()).unwrap();
    assert_eq!(f.telemetry_runs(), 2, "telemetry disable and telemetry status");
    pool.kill();
    pool_driver(&pool).look(&app(), &Cancel::default()).unwrap();
    // Even a new pool on the same home skips the two runs: the result is kept in the private home.
    let other = f.pool(Duration::from_secs(60));
    pool_driver(&other).look(&app(), &Cancel::default()).unwrap();
    assert_eq!(f.telemetry_runs(), 2);
    assert!(f.home().join(".orbit-telemetry-checked").exists());
    // A changed driver file runs the check again.
    std::fs::write(f.bin(), std::fs::read_to_string(f.bin()).unwrap() + "\n# new build\n").unwrap();
    other.kill();
    pool_driver(&other).look(&app(), &Cancel::default()).unwrap();
    assert_eq!(f.telemetry_runs(), 4);
}

#[test]
fn a_failed_telemetry_check_still_fails_closed_for_the_pool() {
    let f = Fixture::new("telemetry_on");
    let pool = f.pool(Duration::from_secs(60));
    assert!(pool.ensure_started().is_err());
    assert!(!f.home().join(".orbit-telemetry-checked").exists(), "a failed check is not remembered");
    assert_eq!(pool_driver(&pool).look(&app(), &Cancel::default()), Err(DriverError::Crash));
}

#[test]
fn the_child_stops_after_the_idle_time_and_old_snapshots_are_stale() {
    let f = Fixture::new("ok");
    let pool = f.pool(Duration::from_millis(300));
    let mut d = pool_driver(&pool);
    d.look(&app(), &Cancel::default()).unwrap();
    let (pid, g) = (f.pid(), d.generation());
    assert!(wait_dead(&pid), "the idle child is stopped");
    assert!(d.generation() > g, "the session sees the stop before it sends a token to a new child");
    // The next call starts a new child on its own.
    let snap = d.look(&app(), &Cancel::default()).unwrap();
    assert_ne!(f.pid(), pid);
    assert_eq!(snap.generation, d.generation());
}

#[test]
fn a_call_keeps_the_child_busy_and_idle_time_counts_after_the_work() {
    let f = Fixture::new("ok");
    let pool = f.pool(Duration::from_millis(600));
    let mut d = pool_driver(&pool);
    let pid = {
        d.look(&app(), &Cancel::default()).unwrap();
        f.pid()
    };
    for _ in 0..5 {
        std::thread::sleep(Duration::from_millis(200));
        d.look(&app(), &Cancel::default()).unwrap();
    }
    assert!(process_alive(&pid), "a call every 200 ms keeps a 600 ms idle child alive");
}

#[test]
fn halt_kills_the_warm_child_at_once_and_the_next_call_starts_a_new_one() {
    let f = Fixture::new("ok");
    let pool = f.pool(Duration::from_secs(60));
    let mut d = pool_driver(&pool);
    d.look(&app(), &Cancel::default()).unwrap();
    let pid = f.pid();
    pool.kill();
    assert!(wait_dead(&pid));
    // The old tokens never reach the new child: the input is refused and nothing is sent.
    assert_eq!(d.act(&target(), &Action::Click { element: 1 }, &Cancel::default()), Ok(Effect::Refused));
    assert_eq!(f.tool_calls().iter().filter(|(n, _)| n == "click").count(), 0);
    d.look(&app(), &Cancel::default()).unwrap();
    assert_ne!(f.pid(), pid);
}

#[test]
fn a_crash_is_never_replayed_and_the_next_call_restarts_transparently() {
    let f = Fixture::new("crash");
    let pool = f.pool(Duration::from_secs(60));
    let mut d = pool_driver(&pool);
    d.look(&app(), &Cancel::default()).unwrap();
    let pid = f.pid();
    assert_eq!(d.act(&target(), &Action::Click { element: 1 }, &Cancel::default()), Err(DriverError::Crash));
    assert_eq!(f.tool_calls().iter().filter(|(n, _)| n == "click").count(), 1);
    assert!(wait_dead(&pid));
    // The next call (a look) starts a new child by itself. The click is not sent again.
    let snap = d.look(&app(), &Cancel::default());
    assert!(snap.is_ok(), "{snap:?}");
    assert_ne!(f.pid(), pid);
    assert_eq!(f.tool_calls().iter().filter(|(n, _)| n == "click").count(), 1, "never replayed");
}

#[test]
fn a_set_cancel_kills_the_warm_child_and_starts_no_new_one() {
    let f = Fixture::new("ok");
    let pool = f.pool(Duration::from_secs(60));
    let mut d = pool_driver(&pool);
    d.look(&app(), &Cancel::default()).unwrap();
    let pid = f.pid();
    let cancel = Cancel::default();
    cancel.set();
    assert_eq!(d.look(&app(), &cancel), Err(DriverError::Cancelled));
    assert!(wait_dead(&pid));
    assert!(!pool.is_running());
}

#[test]
fn dropping_the_last_handle_of_the_pool_kills_the_child() {
    let f = Fixture::new("ok");
    let pool = f.pool(Duration::from_secs(60));
    let mut d = pool_driver(&pool);
    d.look(&app(), &Cancel::default()).unwrap();
    let pid = f.pid();
    drop(pool);
    assert!(process_alive(&pid), "the driver still holds a handle");
    drop(d);
    assert!(wait_dead(&pid));
}
