//! Owns the optional AppKit companion for as long as Orbit is running.
use serde_json::{Value, json};
use std::{process::Stdio, sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tokio::{
    io::AsyncWriteExt,
    sync::{oneshot, watch},
};

pub const MENU_ID: &str = "desktop-companion";

pub struct Companion {
    active: Mutex<Option<oneshot::Sender<()>>>,
    voice: watch::Sender<Value>,
}

impl Default for Companion {
    fn default() -> Self {
        Self {
            active: Mutex::new(None),
            voice: watch::channel(json!({"phase": "connecting", "shortcut": "Control + Option", "character": "lantern"})).0,
        }
    }
}

impl Companion {
    pub fn stop(&self) {
        if let Some(stop) = self.active.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = stop.send(());
        }
    }
}

fn voice_update(phase: &str, shortcut: &str, character: &str) -> Option<Value> {
    (matches!(
        phase,
        "off"
            | "connecting"
            | "permission"
            | "setup"
            | "ready"
            | "preparing"
            | "listening"
            | "transcribing"
            | "thinking"
            | "speaking"
            | "error"
    ) && (1..=100).contains(&shortcut.chars().count())
        && !shortcut.chars().any(char::is_control)
        && matches!(
            character,
            "lantern"
                | "moon"
                | "tide"
                | "dawn"
                | "moss"
                | "ember"
                | "cat"
                | "dog"
                | "butterfly"
                | "caterpillar"
        ))
    .then(|| json!({ "phase": phase, "shortcut": shortcut, "character": character }))
}

/// Only the signed-in main WebView can report the stage. The helper gets no audio or chat text.
#[tauri::command]
pub fn companion_voice_state(
    window: WebviewWindow,
    phase: String,
    shortcut: String,
    character: String,
    activity: Option<String>,
) {
    if window.label() == "main"
        && trusted(&window)
        && let Some(mut update) = voice_update(&phase, &shortcut, &character)
    {
        if let Some(activity) = activity {
            if !valid_activity(&activity) {
                return;
            }
            update["activity"] = Value::String(activity);
        }
        window
            .state::<Companion>()
            .voice
            .send_if_modified(|current| {
                if *current == update {
                    return false;
                }
                *current = update;
                true
            });
    }
}

fn valid_activity(activity: &str) -> bool {
    matches!(
        activity,
        "idle" | "thinking" | "working" | "approval" | "input" | "completed"
    )
}

pub(crate) fn trusted(window: &WebviewWindow) -> bool {
    let port = window
        .state::<crate::Running>()
        .stack
        .lock()
        .ok()
        .and_then(|stack| stack.as_ref().map(|stack| stack.proxy.port()));
    (window.label() == "main"
        || (window.label() == crate::panel::LABEL
            && window.url().is_ok_and(|url| url.path() == "/mini")))
        && port.is_some_and(|port| {
            window
                .url()
                .is_ok_and(|url| url.scheme() == "http" && crate::window::is_app_origin(&url, port))
        })
}

// A missing preference keeps the desktop clear on first launch.
fn preference(app: &AppHandle) -> std::path::PathBuf {
    app.state::<crate::Running>()
        .data
        .join("desktop-companion.enabled")
}

pub fn restore(app: &AppHandle) {
    if preference(app).is_file()
        && let Err(error) = visibility(app, Some(true))
    {
        tracing::warn!(%error, "could not restore desktop companion");
    }
}

#[tauri::command]
pub fn companion_visibility(window: WebviewWindow, enabled: Option<bool>) -> Result<bool, String> {
    if !trusted(&window) {
        return Err("Use the main Orbit window.".into());
    }
    visibility(window.app_handle(), enabled)
}

fn visibility(app: &AppHandle, enabled: Option<bool>) -> Result<bool, String> {
    let companion = app.state::<Companion>();
    let mut active = companion.active.lock().unwrap_or_else(|e| e.into_inner());
    let running = active.as_ref().is_some_and(|sender| !sender.is_closed());
    let Some(show) = enabled else {
        return Ok(running);
    };
    let path = preference(app);
    if show {
        if !running {
            let stop =
                start(app.clone(), companion.voice.subscribe()).map_err(|e| e.to_string())?;
            if !path.is_file() && std::fs::write(path, b"on").is_err() {
                let _ = stop.send(());
                return Err("Could not save the companion preference.".into());
            }
            *active = Some(stop);
        }
    } else {
        if let Err(error) = std::fs::remove_file(path)
            && error.kind() != std::io::ErrorKind::NotFound
        {
            return Err("Could not clear the companion preference.".into());
        }
        if let Some(stop) = active.take() {
            let _ = stop.send(());
        }
    }
    Ok(show)
}

pub fn toggle(app: &AppHandle) {
    if let Err(error) = visibility(app, None).and_then(|on| visibility(app, Some(!on))) {
        app.dialog()
            .message(error)
            .title("Orbit Companion")
            .kind(MessageDialogKind::Warning)
            .show(|_| {});
    }
}

fn start(app: AppHandle, voice: watch::Receiver<Value>) -> anyhow::Result<oneshot::Sender<()>> {
    let binary = crate::launch::screen_helper_path()
        .ok_or_else(|| anyhow::anyhow!("screen helper is missing"))?;
    let resources = crate::launch::resource_dir()
        .map(|path| path.join("sidecar/dist/client/companions"))
        .filter(|path| {
            ["nova.svg", "relay.svg", "prism.svg"]
                .iter()
                .all(|name| path.join(name).is_file())
        })
        .ok_or_else(|| anyhow::anyhow!("companion artwork is missing"))?;
    let mut command = tokio::process::Command::new(binary);
    command
        .arg("--companion")
        .arg(resources)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = {
        let _runtime = tauri::async_runtime::handle().inner().enter();
        command.spawn()?
    };
    if let Some(output) = child.stdout.take() {
        tauri::async_runtime::spawn(async move {
            use tokio::io::{AsyncBufReadExt, BufReader};
            let mut lines = BufReader::new(output).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                // The companion can open a review surface, never submit a decision.
                let tab = match line.as_str() {
                    "chat" => "chat",
                    "approvals" => "approvals",
                    "activity" => "activity",
                    _ => continue,
                };
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || crate::tray::open_panel(&handle, tab));
            }
        });
    }
    let (stop, stopped) = oneshot::channel();
    tauri::async_runtime::spawn(wait_until_stopped(child, stopped, voice));
    Ok(stop)
}

async fn wait_until_stopped(
    mut child: tokio::process::Child,
    stopped: oneshot::Receiver<()>,
    mut voice: watch::Receiver<Value>,
) {
    // Child::wait closes its stdin automatically. Keep the lifetime pipe open outside Child.
    let mut stdin = child.stdin.take();
    let publish = async {
        if let Some(writer) = stdin.as_mut() {
            loop {
                let line = voice.borrow_and_update().to_string() + "\n";
                if writer.write_all(line.as_bytes()).await.is_err()
                    || voice.changed().await.is_err()
                {
                    break;
                }
            }
        }
    };
    tokio::select! {
        _ = child.wait() => return,
        _ = stopped => {},
        _ = publish => {},
    }
    // EOF lets the helper close its own windows. Killing is a fallback if AppKit stalls.
    drop(stdin);
    if tokio::time::timeout(Duration::from_secs(2), child.wait())
        .await
        .is_err()
    {
        let _ = child.kill().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, BufReader};

    #[tokio::test]
    async fn companion_lives_until_the_host_closes_its_pipe() {
        let mut child = tokio::process::Command::new("/bin/cat")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let (stop, stopped) = oneshot::channel();
        let companion = Companion::default();
        let mut frames = BufReader::new(child.stdout.take().unwrap()).lines();
        let mut running = tokio::spawn(wait_until_stopped(
            child,
            stopped,
            companion.voice.subscribe(),
        ));
        let next = tokio::time::timeout(Duration::from_secs(2), frames.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&next).unwrap()["phase"],
            "connecting"
        );
        companion
            .voice
            .send_replace(voice_update("listening", "Control + Option", "moon").unwrap());
        let next = tokio::time::timeout(Duration::from_secs(2), frames.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let update = serde_json::from_str::<Value>(&next).unwrap();
        assert_eq!(update["phase"], "listening");
        assert_eq!(update["character"], "moon");
        assert!(
            tokio::time::timeout(Duration::from_millis(200), &mut running)
                .await
                .is_err()
        );
        stop.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(3), running)
            .await
            .unwrap()
            .unwrap();
    }

    #[test]
    fn companion_activity_is_display_state_only() {
        for value in [
            "idle",
            "thinking",
            "working",
            "approval",
            "input",
            "completed",
        ] {
            assert!(valid_activity(value));
        }
        assert!(!valid_activity("approve"));
        assert!(!valid_activity("working on a private project"));
    }

    #[test]
    fn companion_transport_accepts_only_display_state() {
        assert_eq!(
            voice_update("listening", "Control + Option", "lantern"),
            Some(
                json!({"phase": "listening", "shortcut": "Control + Option", "character": "lantern"})
            )
        );
        assert!(voice_update("transcript", "Control + Option", "lantern").is_none());
        assert!(voice_update("ready", "Control\nOption", "lantern").is_none());
        assert!(voice_update("ready", "Control + Option", "../unknown").is_none());
        for character in [
            "moon",
            "tide",
            "dawn",
            "moss",
            "ember",
            "cat",
            "dog",
            "butterfly",
            "caterpillar",
        ] {
            assert_eq!(
                voice_update("ready", "Control + Option", character).unwrap()["character"],
                character
            );
        }
    }
}
