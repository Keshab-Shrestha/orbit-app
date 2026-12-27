//! The only environment the driver gets (ADR-052). Orbit clears everything and sets five variables.
//!
//! Telemetry finding (driver 0.51.5, checked in a throwaway HOME under `env -i`):
//!
//! - `cua-driver telemetry disable` writes `$HOME/.cua-driver/config.json` with `telemetry_enabled: false`.
//!   `telemetry status` then prints `Telemetry: disabled (source: persisted)`.
//! - The variables `CUA_DRIVER_RS_TELEMETRY_ENABLED=0` and `CUA_TELEMETRY_ENABLED=0` also turn it off
//!   (`source: environment` and `source: environment_compat`).
//!
//! Orbit uses both. It runs `telemetry disable` once in the private HOME, then refuses to go on unless
//! `telemetry status` says `disabled`. The bypass and policy-file variables are never set, because the environment is cleared.
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const DRIVER_PATH: &str = "/usr/bin:/bin";
const CLI_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, PartialEq, Eq)]
pub enum EnvError {
    Home(String),
    Run(String),
    /// Telemetry status could not be confirmed as disabled. The driver does not start.
    TelemetryNotDisabled(String),
}

impl std::fmt::Display for EnvError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Home(e) => write!(f, "private driver home is not usable: {e}"),
            Self::Run(e) => write!(f, "driver command failed: {e}"),
            Self::TelemetryNotDisabled(s) => write!(f, "driver telemetry is not confirmed disabled (status: {s:?}): driver refused"),
        }
    }
}

impl std::error::Error for EnvError {}

/// The full environment of the driver. Nothing else passes through.
pub fn scrubbed_env(home: &Path) -> Vec<(String, String)> {
    vec![
        ("PATH".into(), DRIVER_PATH.into()),
        ("HOME".into(), home.to_string_lossy().into_owned()),
        ("CUA_DRIVER_PERMISSION_MODE".into(), "standard".into()),
        ("CUA_DRIVER_RS_TELEMETRY_ENABLED".into(), "0".into()),
        ("CUA_TELEMETRY_ENABLED".into(), "0".into()),
    ]
}

/// A command with a cleared environment. The caller adds the arguments.
pub fn driver_command(bin: &Path, home: &Path) -> Command {
    let mut cmd = Command::new(bin);
    cmd.env_clear().envs(scrubbed_env(home)).current_dir(home);
    cmd
}

/// True only when the status text says `Telemetry: disabled`. Anything else fails closed.
pub fn telemetry_disabled(status_text: &str) -> bool {
    status_text.lines().any(|l| l.trim().starts_with("Telemetry: disabled"))
}

fn run_capture(bin: &Path, home: &Path, args: &[&str]) -> Result<String, EnvError> {
    let mut child = driver_command(bin, home)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| EnvError::Run(format!("cannot start {}: {e}", bin.display())))?;
    let start = Instant::now();
    let status = loop {
        match child.try_wait().map_err(|e| EnvError::Run(e.to_string()))? {
            Some(s) => break s,
            None if start.elapsed() > CLI_TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(EnvError::Run(format!("`{}` timed out", args.join(" "))));
            }
            None => std::thread::sleep(Duration::from_millis(20)),
        }
    };
    let mut out = String::new();
    if let Some(so) = child.stdout.take() {
        let _ = so.take(64 * 1024).read_to_string(&mut out);
    }
    if !status.success() {
        return Err(EnvError::Run(format!("`{}` exited with {status}", args.join(" "))));
    }
    Ok(out)
}

/// Runs `telemetry disable` once, then `telemetry status`. Fails closed if status is not `disabled`.
pub fn ensure_telemetry_disabled(bin: &Path, home: &Path) -> Result<(), EnvError> {
    std::fs::create_dir_all(home).map_err(|e| EnvError::Home(e.to_string()))?;
    run_capture(bin, home, &["telemetry", "disable"])?;
    let status = run_capture(bin, home, &["telemetry", "status"])?;
    if telemetry_disabled(&status) {
        Ok(())
    } else {
        Err(EnvError::TelemetryNotDisabled(status.lines().next().unwrap_or("").chars().take(80).collect()))
    }
}

/// The file in the private home that remembers a confirmed telemetry check (ADR-060).
const TELEMETRY_MARKER: &str = ".orbit-telemetry-checked";

/// The binary as the marker knows it: size and modification time. A new driver version is a new file, so the check runs again.
fn fingerprint(bin: &Path) -> Option<String> {
    let meta = std::fs::metadata(bin).ok()?;
    let secs = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
    Some(format!("v1 {} {secs}", meta.len()))
}

/// ADR-060: like `ensure_telemetry_disabled`, but the two process runs happen once for each driver file and private home. The
/// result is kept in a marker file in the home. The five scrubbed variables still switch telemetry off in every child.
pub fn ensure_telemetry_disabled_cached(bin: &Path, home: &Path) -> Result<(), EnvError> {
    let marker = home.join(TELEMETRY_MARKER);
    let print = fingerprint(bin);
    if print.is_some() && std::fs::read_to_string(&marker).ok().as_deref().map(str::trim) == print.as_deref() {
        return Ok(());
    }
    ensure_telemetry_disabled(bin, home)?;
    if let Some(print) = print {
        let _ = std::fs::write(&marker, print); // a failed write only means the check runs again next time
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_holds_exactly_the_five_variables() {
        let env = scrubbed_env(Path::new("/priv/home"));
        let keys: Vec<&str> = env.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(
            keys,
            ["PATH", "HOME", "CUA_DRIVER_PERMISSION_MODE", "CUA_DRIVER_RS_TELEMETRY_ENABLED", "CUA_TELEMETRY_ENABLED"]
        );
        assert!(env.contains(&("PATH".into(), "/usr/bin:/bin".into())));
        assert!(env.contains(&("HOME".into(), "/priv/home".into())));
        assert!(env.contains(&("CUA_DRIVER_PERMISSION_MODE".into(), "standard".into())));
    }

    #[test]
    fn env_never_carries_a_bypass_or_policy_variable() {
        for (k, _) in scrubbed_env(Path::new("/h")) {
            assert!(!k.contains("BYPASS") && !k.contains("POLICY") && !k.contains("API_KEY"), "{k}");
        }
    }

    #[test]
    fn status_parsing_fails_closed() {
        assert!(telemetry_disabled("Telemetry: disabled (source: persisted)\nInstallation ID: not created"));
        assert!(!telemetry_disabled("Telemetry: enabled (source: default)"));
        assert!(!telemetry_disabled(""));
        assert!(!telemetry_disabled("garbage"));
    }
}
