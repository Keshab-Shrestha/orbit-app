//! Probe tests. They use the fake MCP server in `tests/fixtures/fake_mcp.sh`, never the real driver.
use crate::cua_env::EnvError;
use crate::cua_probe::{ProbeError, run_probe};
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
        let dir = std::env::temp_dir().join(format!("orbit-cua-fixture-{}-{n}", std::process::id()));
        std::fs::create_dir_all(dir.join("home")).unwrap();
        let src = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake_mcp.sh");
        std::fs::copy(src, dir.join("fake_mcp.sh")).unwrap();
        std::fs::write(dir.join("mode"), mode).unwrap();
        Self { dir }
    }
    fn bin(&self) -> PathBuf {
        self.dir.join("fake_mcp.sh")
    }
    fn home(&self) -> PathBuf {
        self.dir.join("home")
    }
    fn calls(&self) -> String {
        std::fs::read_to_string(self.dir.join("calls.log")).unwrap_or_default()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn probe_passes_and_calls_only_check_permissions() {
    let f = Fixture::new("ok");
    let report = run_probe(&f.bin(), &f.home(), Duration::from_secs(10)).expect("probe");
    assert!(report.tools.is_complete());
    assert_eq!(report.tools.extras, ["kill_app", "run_script"]);
    let calls = f.calls();
    let methods: Vec<&str> = calls.lines().filter_map(|l| l.split("\"method\":\"").nth(1)).filter_map(|s| s.split('"').next()).collect();
    assert_eq!(methods, ["initialize", "notifications/initialized", "tools/list", "tools/call"]);
    let call_lines: Vec<&str> = calls.lines().filter(|l| l.contains("tools/call")).collect();
    assert_eq!(call_lines.len(), 1);
    assert!(call_lines[0].contains("\"name\":\"check_permissions\""));
    for banned in ["kill_app", "run_script", "click", "type_text", "press_key", "set_value", "scroll"] {
        assert!(!calls.contains(&format!("\"name\":\"{banned}\"")), "{banned} was called");
    }
}

#[test]
fn a_renamed_allowed_tool_fails_the_probe_before_any_call() {
    let f = Fixture::new("missing");
    match run_probe(&f.bin(), &f.home(), Duration::from_secs(10)) {
        Err(ProbeError::MissingTools(m)) => assert_eq!(m, ["move_cursor"]),
        other => panic!("expected MissingTools, got {other:?}"),
    }
    assert!(!f.calls().contains("tools/call"));
}

#[test]
fn a_silent_driver_times_out_and_is_killed() {
    let f = Fixture::new("hang");
    let start = Instant::now();
    let r = run_probe(&f.bin(), &f.home(), Duration::from_millis(800));
    assert!(matches!(r, Err(ProbeError::Timeout)), "{r:?}");
    assert!(start.elapsed() < Duration::from_secs(10));
}

#[test]
fn telemetry_not_disabled_stops_before_the_driver_starts() {
    let f = Fixture::new("telemetry_on");
    let r = run_probe(&f.bin(), &f.home(), Duration::from_secs(10));
    assert!(matches!(r, Err(ProbeError::Env(EnvError::TelemetryNotDisabled(_)))), "{r:?}");
    assert_eq!(f.calls(), "");
}

#[test]
fn a_missing_driver_binary_is_an_explicit_error() {
    let f = Fixture::new("ok");
    let r = run_probe(&f.dir.join("nope"), &f.home(), Duration::from_secs(5));
    assert!(matches!(r, Err(ProbeError::Env(EnvError::Run(_)))), "{r:?}");
}

/// Owner runs this by hand: `CUA_DRIVER_BIN=/path/to/cua-driver cargo test -p orbit-computer -- --ignored real_driver`.
/// It uses a throwaway HOME and sends no input. It is never part of `cargo test`.
#[test]
#[ignore]
fn real_driver_probe_sends_no_input() {
    let bin = PathBuf::from(std::env::var("CUA_DRIVER_BIN").expect("set CUA_DRIVER_BIN"));
    let home = std::env::temp_dir().join(format!("orbit-cua-real-home-{}", std::process::id()));
    let r = run_probe(&bin, &home, Duration::from_secs(30));
    let _ = std::fs::remove_dir_all(&home);
    let report = r.expect("probe");
    println!("extras: {}, permissions: {}", report.tools.extras.len(), report.permissions);
}
