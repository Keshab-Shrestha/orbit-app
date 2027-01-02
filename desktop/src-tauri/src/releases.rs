use serde_json::Value;
use std::{
    os::unix::{fs::OpenOptionsExt, process::CommandExt},
    path::Path,
    process::{Command, Stdio},
};
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};

const SCRIPT: &str = concat!(
    "import sys\n__file__=sys.argv.pop(1)\n",
    include_str!("../../../scripts/orbit-release.py")
);
const RECOVERY: &str = "/Applications/.Orbit-local-recovery";

#[tauri::command]
pub async fn release_center(
    window: tauri::WebviewWindow,
    action: String,
    revision: String,
) -> Result<Value, String> {
    if window.label() != "main" || !crate::companion::trusted(&window) {
        return Err("Open the installed Orbit application.".into());
    }
    let recovery = Path::new(RECOVERY);
    // A downloaded app has no source to build from. Settings hides the section for this answer.
    if action == "overview" && !recovery.join("versions.json").exists() {
        return Ok(Value::Null);
    }
    if std::env::current_exe().ok().as_deref()
        != Some(Path::new("/Applications/Orbit.app/Contents/MacOS/orbit"))
    {
        return Err("Open the installed Orbit application.".into());
    }
    let receipt: Value = std::fs::read(recovery.join("versions.json"))
        .ok()
        .and_then(|raw| serde_json::from_slice(&raw).ok())
        .ok_or("No managed installation.")?;
    let checkout = Path::new(
        receipt["checkout"]
            .as_str()
            .ok_or("Checkout not registered.")?,
    );
    if !checkout.is_absolute()
        || checkout.canonicalize().ok().as_deref() != Some(checkout)
        || !checkout.join(".git").exists()
    {
        return Err("Local Orbit checkout unavailable.".into());
    }
    let mut cmd = Command::new("/usr/bin/python3");
    let home = std::env::var("HOME").map_err(|_| "Home unavailable")?;
    cmd.args(["-I","-B","-c",SCRIPT]).arg(checkout.join("scripts/orbit-release.py")).arg(&action)
        .current_dir(checkout).env_clear().env("HOME",&home).env("LANG","en_US.UTF-8")
        .env("PATH",format!("{home}/.rustup/toolchains/1.99.1-aarch64-apple-darwin/bin:{home}/.local/bin:{home}/.bun/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"))
        .stdin(Stdio::null());
    if action == "overview" {
        return tauri::async_runtime::spawn_blocking(move || {
            let out = cmd
                .output()
                .map_err(|_| "Could not read the local build history.")?;
            if !out.status.success() {
                return Err("Release information unavailable.".to_owned());
            }
            serde_json::from_slice(&out.stdout).map_err(|_| "Unreadable release report.".into())
        })
        .await
        .map_err(|_| "Release check interrupted.")?;
    }
    if revision.len() != 40 || !revision.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Refresh release details first.".into());
    }
    let (verb, detail) = match action.as_str() {
        "prepare" => (
            "Rebuild",
            "Build a new version from this source in the background. This runs its build scripts, so continue only if you trust the code.",
        ),
        "preview" => (
            "Preview",
            "Launch this build with a temporary profile. It can access Mac resources. Quit the preview to discard its data.",
        ),
        "apply" => (
            "Restart",
            "Back up data, install the new version and restart Orbit. If it does not start, the earlier version comes back.",
        ),
        _ => return Err("Unsupported action.".into()),
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .message(format!(
            "{}\n\n{}\n{}",
            detail,
            checkout.display(),
            revision
        ))
        .title("Orbit release")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Cancel".into(),
            verb.into(),
        ))
        .show_with_result(move |answer| {
            let _ = tx.send(matches!(answer,MessageDialogResult::Custom(ref value) if value==verb));
        });
    if !matches!(rx.await, Ok(true)) {
        return Err("Cancelled.".into());
    }
    let log = std::fs::OpenOptions::new()
        .append(true)
        .create(true)
        .mode(0o600)
        .custom_flags(0x100)
        .open(recovery.join("update.log"))
        .map_err(|_| "Could not open update log.")?;
    cmd.arg(revision)
        .process_group(0)
        .stdout(log.try_clone().map_err(|_| "Log unavailable.")?)
        .stderr(log);
    let mut child = cmd.spawn().map_err(|_| "Cannot start release manager.")?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(Value::Null)
}
