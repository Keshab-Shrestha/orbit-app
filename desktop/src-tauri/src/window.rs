//! The launch task, the main window and the failure dialog.
use crate::{Running, launch};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

const MAIN: &str = "main";

/// Start everything, then open the window. On failure show a dialog with the log path and quit.
pub async fn launch(app: AppHandle) {
    let data = app.state::<Running>().data.clone();
    if crate::engine::attached() {
        let generation = socket_generation(&data);
        match crate::engine::connect(&data).await {
            Ok((entry, port)) => {
                if open_window(&app, &entry, port).is_err() {
                    fatal(&app, "Could not open the attached workspace.");
                } else {
                    tauri::async_runtime::spawn(automation_heartbeat(app.clone()));
                    // The disposable Studio shell can open a second, independently signed-in
                    // client. Each window gets a distinct one-time entry and cookie store.
                    #[cfg(debug_assertions)]
                    if app.config().identifier == "dev.orbit.lab"
                        && std::env::var_os("ORBIT_STUDIO_PEER").is_some()
                        && let Ok((peer, owner)) = crate::engine::connect(&data).await
                        && owner == port
                        && let Ok(url) = peer.parse::<Url>()
                    {
                        let result = WebviewWindowBuilder::new(&app, "studio-peer", WebviewUrl::External(url))
                            .title("Orbit Lab · Second client")
                            .inner_size(405.0, 780.0)
                            .incognito(true)
                            .on_navigation(move |url| allow_navigation(url, owner))
                            .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                            .build();
                        if result.is_err() { tracing::warn!("Could not open the second Studio client"); }
                    }
                    watch_engine(&app, &data, port, generation).await;
                }
            }
            Err(err) => fatal(&app, &format!("{err:#}")),
        }
        return;
    }
    let mut original_port = None;
    let mut budget = crate::engine::RecoveryBudget::default();
    loop {
        let stack = match launch::start(&data).await {
            Ok(s) => s,
            Err(err) => {
                if app.state::<Running>().quitting.load(Ordering::SeqCst) {
                    return;
                }
                return fatal(&app, &format!("{err:#}"));
            }
        };
        if app.state::<Running>().quitting.load(Ordering::SeqCst) {
            stack.shutdown().await;
            return;
        }
        let (entry, port, died) = match stack.enter_url() {
            Ok(u) => (u, stack.proxy.port(), stack.proxy.sidecar_exit()),
            Err(err) => {
                stack.shutdown().await;
                return fatal(&app, &format!("{err:#}"));
            }
        };
        crate::computer_approval::start(app.clone(), stack.proxy.computer_hub());
        // GUI only: the headless smoke never reaches this line, so it attaches nothing.
        crate::driver_install::attach_at_startup(data.clone(), stack.proxy.computer_hub());
        *app.state::<Running>()
            .stack
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(stack);
        if let Some(original) = original_port {
            if !reattach(&app, original, port, &entry) {
                return;
            }
        } else {
            original_port = Some(port);
            if let Err(err) = open_window(&app, &entry, port) {
                return fatal(&app, &format!("cannot open the window: {err}"));
            }
            // ADR-107. The mini bar opens a moment later, when the setting is on (ADR-108: off by default).
            tauri::async_runtime::spawn(crate::mini::open_after_launch(app.clone()));
            // ADR-108. The panel loads hidden a moment later, so that its title keeps the badge current.
            tauri::async_runtime::spawn(crate::panel::create_after_launch(app.clone()));
            // Keep Orbit Automations ticking even when the main window is hidden (WKWebView throttles JS timers).
            tauri::async_runtime::spawn(automation_heartbeat(app.clone()));
        }
        let message = died.await;
        let state = app.state::<Running>();
        if state.quitting.load(Ordering::SeqCst) {
            return;
        }
        let Some(delay) = budget.next_delay() else {
            return fatal(&app, &message);
        };
        tracing::warn!(%message, ?delay, "Recovering embedded engine");
        let stack = state.stack.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(stack) = stack {
            stack.shutdown().await;
        }
        tokio::time::sleep(delay).await;
        if state.quitting.load(Ordering::SeqCst) {
            return;
        }
    }
}

// Keep the WebView pinned to its original origin. Never send an entry URL to
// the external browser if another process took the previous port.
fn reattach(app: &AppHandle, original: u16, port: u16, entry: &str) -> bool {
    if original == port
        && let Some(window) = app.get_webview_window(MAIN)
        && let Ok(url) = Url::parse(entry)
        && window.navigate(url).is_ok()
    {
        tracing::info!("Reattached workspace after engine recovery");
        return true;
    }
    fatal(
        app,
        "Orbit Engine restarted on a different endpoint or the window could not reconnect. Reopen Orbit.",
    );
    false
}

fn socket_generation(data: &std::path::Path) -> Option<(u64, std::time::SystemTime)> {
    use std::os::unix::fs::MetadataExt;
    let meta = std::fs::symlink_metadata(data.join("workspace.sock")).ok()?;
    Some((meta.ino(), meta.modified().ok()?))
}

async fn watch_engine(
    app: &AppHandle,
    data: &std::path::Path,
    port: u16,
    mut generation: Option<(u64, std::time::SystemTime)>,
) {
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        if app.state::<Running>().quitting.load(Ordering::SeqCst) {
            return;
        }
        let next = socket_generation(data);
        if next.is_none() || next == generation {
            continue;
        }
        if let Ok((entry, new_port)) = crate::engine::connect(data).await {
            if !reattach(app, port, new_port, &entry) {
                return;
            }
            generation = next;
        }
    }
}

/// Tells the page that the title bar floats over it. The page styles `html.tauri-overlay`.
#[cfg(target_os = "macos")]
const OVERLAY_SCRIPT: &str = "(function(){var add=function(){document.documentElement.classList.add('tauri-overlay')};\
if(document.documentElement){add()}else{document.addEventListener('DOMContentLoaded',add)}})()";

/// Default on. The page fills the window under a floating title bar and draws its own title strip.
/// The file `<data dir>/native-titlebar` is the kill switch: with it the window has the standard title bar.
#[cfg(any(target_os = "macos", test))]
fn use_overlay(data: &std::path::Path) -> bool {
    !data.join("native-titlebar").exists()
}

fn open_window(app: &AppHandle, entry: &str, port: u16) -> tauri::Result<()> {
    let url: Url = entry
        .parse()
        .map_err(|e| tauri::Error::Anyhow(anyhow::Error::new(e)))?;
    let handle = app.clone();
    let builder = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::External(url))
        .title("Orbit")
        .inner_size(1280.0, 800.0)
        .min_inner_size(960.0, 640.0)
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .devtools(cfg!(debug_assertions))
        // The window shows the loopback origin only. Any other link opens in the default browser.
        .on_navigation(move |url| allow_navigation(url, port))
        .on_new_window(|url, _features| {
            open_external(&url);
            tauri::webview::NewWindowResponse::Deny
        });
    let builder = if app.config().identifier=="dev.orbit.preview" {
        builder.incognito(true).title("Orbit Preview").initialization_script("window.__orbitPreview = true;")
    } else {builder};
    let builder = if std::env::var_os("ORBIT_INSTALL_TRIAL").is_some() {
        builder.initialization_script("window.__orbitInstallTrial = true;")
    } else {
        builder
    };
    #[cfg(debug_assertions)]
    let builder = if app.config().identifier == "dev.orbit.lab"
        && std::env::var_os("ORBIT_STUDIO_RUN").is_some()
    {
        builder.initialization_script("window.__orbitLabPrimary = true;")
    } else {
        builder
    };
    #[cfg(target_os = "macos")]
    let builder = if use_overlay(&app.state::<Running>().data) {
        builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .initialization_script(OVERLAY_SCRIPT)
    } else {
        builder
    };
    builder.build()?.on_window_event(move |event| {
        // Close hides the window, as a Mac app does. Dock click or a second launch shows it again.
        if let WindowEvent::CloseRequested { api, .. } = event
            && !handle.state::<Running>().quitting.load(Ordering::SeqCst)
        {
            if handle.config().identifier=="dev.orbit.preview" { crate::request_quit(&handle); return; }
            api.prevent_close();
            if let Some(w) = handle.get_webview_window(MAIN) {
                let _ = w.hide();
            }
        }
    });
    Ok(())
}

/// True for the proxy origin (any path), `about:blank` and `about:srcdoc`. `about:srcdoc` is the page that an app runs as in its locked
/// iframe (ADR-076): it holds markup that the window itself put there, not a web address, so it loads nothing from outside.
pub fn is_app_origin(url: &Url, port: u16) -> bool {
    matches!(url.as_str(), "about:blank" | "about:srcdoc")
        || (url.scheme() == "http"
            && url.host_str() == Some("127.0.0.1")
            && url.port() == Some(port))
}

pub(crate) fn allow_navigation(url: &Url, port: u16) -> bool {
    if is_app_origin(url, port) {
        return true;
    }
    open_external(url);
    false
}

pub(crate) fn open_external(url: &Url) {
    // Only web links. No file:, no custom schemes.
    if matches!(url.scheme(), "http" | "https") {
        let _ = std::process::Command::new("/usr/bin/open")
            .arg(url.as_str())
            .spawn();
    }
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

async fn automation_heartbeat(app: AppHandle) {
    let mut interval = tokio::time::interval(std::time::Duration::from_secs(30));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    interval.tick().await; // skip immediate first tick on launch
    loop {
        interval.tick().await;
        if app.state::<Running>().quitting.load(Ordering::SeqCst) {
            break;
        }
        if let Some(w) = app.get_webview_window(MAIN) {
            let _ = w.eval("window.dispatchEvent(new CustomEvent('orbit-automation-tick'))");
        }
    }
}

fn fatal(app: &AppHandle, message: &str) {
    tracing::error!("{message}");
    let logs = launch::log_dir(&app.state::<Running>().data);
    app.dialog()
        .message(format!("{message}\n\nLogs: {}", logs.display()))
        .title("Orbit could not run")
        .kind(MessageDialogKind::Error)
        .blocking_show();
    app.state::<Running>()
        .quitting
        .store(true, Ordering::SeqCst);
    app.exit(1);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_proxy_origin_loads_in_the_window() {
        let ok = |s: &str| is_app_origin(&s.parse().unwrap(), 4000);
        assert!(ok("http://127.0.0.1:4000/"));
        assert!(ok("http://127.0.0.1:4000/settings?x=1"));
        assert!(ok("about:blank"));
        assert!(
            ok("about:srcdoc"),
            "the locked iframe of an app loads as about:srcdoc (ADR-076)"
        );
        assert!(!ok("about:config"));
        assert!(!ok("http://127.0.0.1:4001/"));
        assert!(!ok("http://localhost:4000/"));
        assert!(!ok("https://127.0.0.1:4000/"));
        assert!(!ok("http://127.0.0.1.evil.com:4000/"));
        assert!(!ok("file:///etc/passwd"));
    }

    #[test]
    fn the_flag_file_turns_the_overlay_title_bar_off() {
        let dir = std::env::temp_dir().join(format!("orbit-titlebar-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(use_overlay(&dir));
        std::fs::write(dir.join("overlay-titlebar"), "").unwrap();
        assert!(use_overlay(&dir), "the old opt-in file is not read");
        std::fs::write(dir.join("native-titlebar"), "").unwrap();
        assert!(!use_overlay(&dir));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// WebKit asks macOS for the microphone only if the bundle says why (NSMicrophoneUsageDescription).
    #[test]
    fn bundle_plist_explains_the_microphone() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let conf = std::fs::read_to_string(dir.join("tauri.conf.json")).unwrap();
        assert!(conf.contains("\"infoPlist\": \"Info.plist\""));
        let plist = std::fs::read_to_string(dir.join("Info.plist")).unwrap();
        assert!(plist.contains("<key>NSMicrophoneUsageDescription</key>"));
        assert!(
            plist.contains("<key>NSSupportsAutomaticTermination</key>")
                && plist.contains("<key>NSSupportsSuddenTermination</key>"),
            "menu-bar app must opt out of macOS TAL automatic/sudden termination when its main window hides"
        );
    }
}
