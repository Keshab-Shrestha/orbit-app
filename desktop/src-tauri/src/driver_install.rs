//! Install and attach the computer driver (ADR-054). Orbit decides: the owner answers a native dialog first,
//! and nothing runs when the owner declines. This file never turns `liveInput` on and never posts input.
use orbit_computer::{
    cua_install::{ApprovalRequest, Approver, InstallError, install_driver, installed_driver},
    cua_install_sys::{CurlDownloader, SystemSignatureChecker},
    cua_probe::{PROBE_TIMEOUT, run_probe},
};
use orbit_proxy::computer::{ComputerHub, LiveSpec};
use std::{
    path::{Path, PathBuf},
    sync::{atomic::{AtomicBool, Ordering}, mpsc},
};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};

const TITLE_DOWNLOAD: &str = "Orbit — Download the computer driver";
const TITLE_DONE: &str = "Orbit — Driver installed";
const TITLE_FAILED: &str = "Orbit — Driver install failed";
const YES: &str = "Download";
const NO: &str = "Cancel";
/// One install at a time. A second menu click while one runs does nothing.
static BUSY: AtomicBool = AtomicBool::new(false);

/// The private HOME of the driver child.
fn driver_home(data: &Path) -> PathBuf {
    data.join("driver-home")
}

/// Size in decimal units, for example `69.4 MB`.
pub fn human_size(bytes: u64) -> String {
    const UNITS: [&str; 4] = ["B", "KB", "MB", "GB"];
    let mut value = bytes as f64;
    let mut unit = 0;
    while value >= 1000.0 && unit < UNITS.len() - 1 {
        value /= 1000.0;
        unit += 1;
    }
    if unit == 0 { format!("{bytes} B") } else { format!("{value:.1} {}", UNITS[unit]) }
}

/// The text of the download dialog.
pub fn request_text(r: &ApprovalRequest) -> String {
    format!(
        "Download the computer driver?\n\nHost: {}\nFile: {}\nSize: {} ({} bytes)\nSHA-256:\n{}\n\n\
         Orbit downloads this one pinned file from this host and nothing else. Orbit checks the size, the hash \
         and the code signature before it keeps the file. Orbit then runs one check without input.",
        r.host, r.file_name, human_size(r.size), r.size, r.sha256
    )
}

/// The text of the final dialog.
pub fn result_text(outcome: &Result<String, String>) -> String {
    match outcome {
        Ok(note) => format!("Driver installed and verified. {note}\nLive input stays off until you turn it on."),
        Err(err) => format!("Driver install failed: {err}\nNothing was attached."),
    }
}

/// The native dialog as `Approver`. It blocks the calling thread, so call it off the UI thread only.
struct DialogApprover(AppHandle);

impl Approver for DialogApprover {
    fn approve(&self, request: &ApprovalRequest) -> bool {
        let (tx, rx) = mpsc::channel();
        self.0
            .dialog()
            .message(request_text(request))
            .title(TITLE_DOWNLOAD)
            .kind(MessageDialogKind::Warning)
            // Two buttons. Cancel is first and the default: Enter, Escape and closing all refuse.
            .buttons(MessageDialogButtons::OkCancelCustom(NO.into(), YES.into()))
            .show_with_result(move |result| {
                let _ = tx.send(matches!(result, MessageDialogResult::Custom(ref label) if label == YES));
            });
        rx.recv().unwrap_or(false)
    }
}

/// Probe the driver, then hand it to the hub. The hub keeps live input off until its other gates hold.
fn probe_and_attach(bin: &Path, data: &Path, hub: &ComputerHub) -> Result<(), String> {
    let home = driver_home(data);
    run_probe(bin, &home, PROBE_TIMEOUT).map_err(|e| e.to_string())?;
    hub.attach_live_driver(Some(LiveSpec { bin: bin.to_path_buf(), home }));
    Ok(())
}

fn hub_of(app: &AppHandle) -> Option<ComputerHub> {
    app.state::<crate::Running>().stack.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|s| s.proxy.computer_hub())
}

/// `None` when the owner declined: nothing ran and nothing is shown.
fn install_and_attach(app: &AppHandle, data: &Path) -> Option<Result<String, String>> {
    let Some(hub) = hub_of(app) else { return Some(Err("Orbit is still starting. Try again in a moment.".into())) };
    let (bin, note) = match install_driver(data, &DialogApprover(app.clone()), &CurlDownloader, &SystemSignatureChecker) {
        Ok(bin) => (bin, ""),
        Err(InstallError::Declined) => return None,
        Err(InstallError::AlreadyInstalled(_)) => match installed_driver(data, &SystemSignatureChecker) {
            Ok(Some(bin)) => (bin, "It was already installed."),
            Ok(None) => return Some(Err("the driver folder exists but holds no driver".into())),
            Err(e) => return Some(Err(e.to_string())),
        },
        Err(e) => return Some(Err(e.to_string())),
    };
    Some(probe_and_attach(&bin, data, &hub).map(|()| note.into()))
}

/// Menu action. Runs on a blocking task. The owner declining ends it with no dialog and no work.
pub fn run_menu(app: AppHandle) {
    if BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let data = app.state::<crate::Running>().data.clone();
        let outcome = install_and_attach(&app, &data);
        BUSY.store(false, Ordering::SeqCst);
        let Some(outcome) = outcome else { return };
        tracing::info!(ok = outcome.is_ok(), "driver install ended");
        let (title, kind) = if outcome.is_ok() { (TITLE_DONE, MessageDialogKind::Info) } else { (TITLE_FAILED, MessageDialogKind::Error) };
        app.dialog().message(result_text(&outcome)).title(title).kind(kind).show(|_| {});
    });
}

/// Startup: attach an installed driver if it verifies. Absence is normal. Any failure logs one WARN and attaches nothing.
pub fn attach_at_startup(data: PathBuf, hub: ComputerHub) {
    tauri::async_runtime::spawn_blocking(move || {
        let bin = match installed_driver(&data, &SystemSignatureChecker) {
            Ok(Some(bin)) => bin,
            Ok(None) => return tracing::debug!("no computer driver installed"),
            Err(err) => return tracing::warn!(%err, "computer driver not attached: check failed"),
        };
        match probe_and_attach(&bin, &data, &hub) {
            Ok(()) => tracing::info!("computer driver attached"),
            Err(err) => tracing::warn!(%err, "computer driver not attached: probe failed"),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_use_decimal_units() {
        assert_eq!(human_size(0), "0 B");
        assert_eq!(human_size(999), "999 B");
        assert_eq!(human_size(1500), "1.5 KB");
        assert_eq!(human_size(69_414_991), "69.4 MB");
    }

    #[test]
    fn dialog_text_shows_every_fact_and_the_one_file_promise() {
        let r = ApprovalRequest { host: "h.example".into(), file_name: "f.tar.gz".into(), size: 2_000_000, sha256: "ab".repeat(32), url: "https://h.example/f".into() };
        let t = request_text(&r);
        for part in ["h.example", "f.tar.gz", "2.0 MB", &"ab".repeat(32), "one pinned file", "nothing else"] {
            assert!(t.contains(part), "missing {part}");
        }
        assert!(!t.contains("https://"));
        assert!(result_text(&Err("boom".into())).contains("boom"));
        assert!(result_text(&Ok(String::new())).contains("installed and verified"));
    }
}
