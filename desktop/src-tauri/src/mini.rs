//! ADR-107, changed by ADR-108 (off by default, clear and rounded). The mini bar: a small window at the top of the main screen. It rests as a pill and grows when the cursor is on it.
//! It needs no IPC. Rust polls the cursor to grow and shrink the window. The page links back to the app through one URL
//! (`/__open?to=<path>`) that the navigation handler validates and cancels.
use crate::{Running, window};
use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    menu::CheckMenuItem,
};

pub const LABEL: &str = "mini";
pub const MENU_ID: &str = "mini-bar";
const COLLAPSED: (f64, f64) = (240.0, 34.0);
const EXPANDED: (f64, f64) = (380.0, 340.0);
const POLL: Duration = Duration::from_millis(80);
const EXPAND_AFTER_MS: u64 = 120;
const COLLAPSE_AFTER_MS: u64 = 700;
/// The main window signs in through a one-time URL. The bar waits so that it finds the session cookie.
const START_DELAY: Duration = Duration::from_millis(2000);
const SETTINGS_FILE: &str = "mini-bar.json";
const OPEN_PATH: &str = "/__open";
const MAX_OPEN_PATH: usize = 2048;

// ---- Pure parts: geometry, dwell timers, link check, settings file. ----

/// A rectangle in one unit (logical pixels). The origin is the top left of the desktop.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn contains(&self, px: f64, py: f64) -> bool {
        px >= self.x && px < self.x + self.w && py >= self.y && py < self.y + self.h
    }

    /// The same top edge and horizontal centre, with a new size.
    pub fn resized_at_top_centre(&self, w: f64, h: f64) -> Rect {
        Rect { x: self.x + (self.w - w) / 2.0, y: self.y, w, h }
    }
}

/// The bar of size `w` x `h`: centred on the work area, on its top edge (below the menu bar and the notch).
pub fn start_rect(work: Rect, w: f64, h: f64) -> Rect {
    Rect { x: work.x + (work.w - w) / 2.0, y: work.y, w, h }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Mode {
    #[default]
    Collapsed,
    Expanded,
}

impl Mode {
    fn size(self) -> (f64, f64) {
        match self {
            Mode::Collapsed => COLLAPSED,
            Mode::Expanded => EXPANDED,
        }
    }
}

/// The dwell timers. Time comes in as milliseconds, so a test needs no clock.
#[derive(Debug, Default)]
pub struct Hover {
    mode: Mode,
    /// When the cursor started to be on the other side of the rule for the current mode.
    since: Option<u64>,
}

impl Hover {
    /// Feed one sample. Returns the new mode when it changes.
    /// Collapsed: the cursor must stay inside for `EXPAND_AFTER_MS`. Expanded: it must stay outside for `COLLAPSE_AFTER_MS`.
    pub fn tick(&mut self, inside: bool, now_ms: u64) -> Option<Mode> {
        let (wanted, after, next) = match self.mode {
            Mode::Collapsed => (inside, EXPAND_AFTER_MS, Mode::Expanded),
            Mode::Expanded => (!inside, COLLAPSE_AFTER_MS, Mode::Collapsed),
        };
        if !wanted {
            self.since = None;
            return None;
        }
        let start = *self.since.get_or_insert(now_ms);
        if now_ms.saturating_sub(start) < after {
            return None;
        }
        self.mode = next;
        self.since = None;
        Some(next)
    }
}

/// True for an in-app path: starts with one `/`, no scheme, no host, no backslash, no control character.
pub fn is_safe_app_path(path: &str) -> bool {
    path.starts_with('/')
        && !path.starts_with("//")
        && path.len() <= MAX_OPEN_PATH
        && !path.chars().any(|c| c == '\\' || c.is_control())
}

/// The in-app path of an open-link (`http://127.0.0.1:<port>/__open?to=<path>`), or `None` for any other URL or an unsafe path.
pub fn open_target(url: &Url, port: u16) -> Option<String> {
    if !window::is_app_origin(url, port) || url.scheme() != "http" || url.path() != OPEN_PATH {
        return None;
    }
    let to = url.query_pairs().find(|(key, _)| key == "to")?.1.into_owned();
    is_safe_app_path(&to).then_some(to)
}

fn settings_path(data: &Path) -> PathBuf {
    data.join(SETTINGS_FILE)
}

/// The owner's choice. Off when the file is missing, unreadable or wrong (ADR-108). A stored value wins.
pub fn read_enabled(data: &Path) -> bool {
    std::fs::read_to_string(settings_path(data))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| value.get("enabled")?.as_bool())
        .unwrap_or(false)
}

pub fn write_enabled(data: &Path, enabled: bool) -> std::io::Result<()> {
    std::fs::create_dir_all(data)?;
    let path = settings_path(data);
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::json!({ "enabled": enabled }).to_string())?;
    std::fs::rename(tmp, path)
}

// ---- Tauri parts. ----

/// Each new bar gets a new number. A poll task of an older bar stops when it sees a newer number.
static GENERATION: AtomicU64 = AtomicU64::new(0);

/// The check item of the View menu, as the file says.
pub fn menu_item(app: &AppHandle) -> tauri::Result<CheckMenuItem<tauri::Wry>> {
    let on = read_enabled(&app.state::<Running>().data);
    CheckMenuItem::with_id(app, MENU_ID, "Show Floating Bar", true, on, None::<&str>)
}

/// Called once after the main window opens. Waits a moment, then opens the bar when the setting is on.
pub async fn open_after_launch(app: AppHandle) {
    tokio::time::sleep(START_DELAY).await;
    let data = app.state::<Running>().data.clone();
    if read_enabled(&data) {
        open(&app);
    }
}

/// The menu item was clicked: flip the setting, then open or close the bar.
pub fn toggle(app: &AppHandle) {
    let data = app.state::<Running>().data.clone();
    let on = !read_enabled(&data);
    if let Err(err) = write_enabled(&data, on) {
        tracing::warn!("cannot save the mini bar setting: {err}");
    }
    if let Some(item) = app.menu().and_then(|m| m.get(MENU_ID)).and_then(|k| k.as_check_menuitem().cloned()) {
        let _ = item.set_checked(on);
    }
    crate::tray::sync_floating_bar(on);
    if on {
        open(app);
    } else if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.close();
    }
}

/// Open the bar unless it exists or the app has not started yet.
pub fn open(app: &AppHandle) {
    if app.get_webview_window(LABEL).is_some() || app.state::<Running>().quitting.load(Ordering::SeqCst) {
        return;
    }
    let endpoint = app.state::<Running>().stack.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|s| (s.proxy.url(), s.proxy.port()));
    let Some((origin, port)) = endpoint else { return };
    match build(app, &origin, port) {
        Ok(()) => spawn_hover_task(app.clone()),
        Err(err) => tracing::warn!("cannot open the mini bar: {err}"),
    }
}

fn build(app: &AppHandle, origin: &str, port: u16) -> tauri::Result<()> {
    let url: Url = format!("{origin}/mini").parse().map_err(|e| tauri::Error::Anyhow(anyhow::Error::new(e)))?;
    let (w, h) = COLLAPSED;
    let at = work_area(app).map(|work| start_rect(work, w, h));
    let handle = app.clone();
    let mut builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(url))
        .title("Orbit mini bar")
        .inner_size(w, h)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible_on_all_workspaces(true)
        // Clear, so that the page can draw a pill and a rounded card. The shadow follows the shape. Needs `macos-private-api`.
        .transparent(true)
        .shadow(true)
        .devtools(cfg!(debug_assertions))
        .on_navigation(move |url| {
            if let Some(path) = open_target(url, port) {
                open_in_main(&handle, &path);
                return false;
            }
            window::allow_navigation(url, port)
        })
        .on_new_window(|url, _features| {
            window::open_external(&url);
            tauri::webview::NewWindowResponse::Deny
        });
    builder = match at {
        Some(r) => builder.position(r.x, r.y),
        None => builder.center(),
    };
    builder.build()?;
    Ok(())
}

/// The work area of the primary monitor in logical pixels. It leaves out the menu bar and the notch area.
fn work_area(app: &AppHandle) -> Option<Rect> {
    app.primary_monitor().ok().flatten().map(|monitor| monitor_work_area(&monitor))
}

/// The work area of one monitor in logical pixels.
pub(crate) fn monitor_work_area(monitor: &tauri::Monitor) -> Rect {
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    Rect {
        x: f64::from(area.position.x) / scale,
        y: f64::from(area.position.y) / scale,
        w: f64::from(area.size.width) / scale,
        h: f64::from(area.size.height) / scale,
    }
}

/// Show the main window and send it to an in-app path. The path is already checked.
pub(crate) fn open_in_main(app: &AppHandle, path: &str) {
    window::show_main(app);
    let Some(main) = app.get_webview_window("main") else { return };
    // A JSON string is a valid JavaScript string literal.
    if let Ok(literal) = serde_json::to_string(path) {
        let _ = main.eval(format!("location.assign({literal})"));
    }
}

fn spawn_hover_task(app: AppHandle) {
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn(async move {
        let started = Instant::now();
        let mut hover = Hover::default();
        let mut interval = tokio::time::interval(POLL);
        loop {
            interval.tick().await;
            let Some(window) = app.get_webview_window(LABEL) else { break };
            if GENERATION.load(Ordering::SeqCst) != generation || app.state::<Running>().quitting.load(Ordering::SeqCst) {
                break;
            }
            let now = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
            poll_once(&app, &window, &mut hover, now);
        }
    });
}

fn poll_once(app: &AppHandle, window: &WebviewWindow, hover: &mut Hover, now_ms: u64) {
    let (Ok(scale), Ok(cursor), Ok(pos), Ok(size)) =
        (window.scale_factor(), app.cursor_position(), window.outer_position(), window.outer_size())
    else {
        return;
    };
    let rect = Rect {
        x: f64::from(pos.x) / scale,
        y: f64::from(pos.y) / scale,
        w: f64::from(size.width) / scale,
        h: f64::from(size.height) / scale,
    };
    let inside = rect.contains(cursor.x / scale, cursor.y / scale);
    let Some(mode) = hover.tick(inside, now_ms) else { return };
    let (w, h) = mode.size();
    let next = rect.resized_at_top_centre(w, h);
    // No set_focus: the bar grows without taking the keyboard from another app.
    let _ = window.set_size(LogicalSize::new(w, h));
    let _ = window.set_position(LogicalPosition::new(next.x, next.y));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> Url {
        s.parse().unwrap()
    }

    #[test]
    fn rect_contains_its_inside_and_not_its_far_edges() {
        let r = Rect { x: 100.0, y: 0.0, w: 240.0, h: 30.0 };
        assert!(r.contains(100.0, 0.0));
        assert!(r.contains(339.9, 29.9));
        assert!(!r.contains(340.0, 10.0));
        assert!(!r.contains(200.0, 30.0));
        assert!(!r.contains(99.9, 10.0));
        assert!(!r.contains(200.0, -1.0));
    }

    #[test]
    fn resize_keeps_the_top_centre() {
        let r = Rect { x: 100.0, y: 24.0, w: 240.0, h: 30.0 };
        let big = r.resized_at_top_centre(380.0, 340.0);
        assert_eq!(big, Rect { x: 30.0, y: 24.0, w: 380.0, h: 340.0 });
        assert_eq!(big.resized_at_top_centre(240.0, 30.0), r);
    }

    #[test]
    fn start_rect_is_centred_at_the_top_of_the_work_area() {
        let work = Rect { x: 0.0, y: 38.0, w: 1920.0, h: 1042.0 };
        let r = start_rect(work, 240.0, 30.0);
        assert_eq!(r, Rect { x: 840.0, y: 38.0, w: 240.0, h: 30.0 });
        let shifted = start_rect(Rect { x: 100.0, y: 0.0, w: 1000.0, h: 800.0 }, 240.0, 30.0);
        assert_eq!(shifted.x, 480.0);
    }

    #[test]
    fn bar_expands_only_after_the_dwell_time() {
        let mut h = Hover::default();
        assert_eq!(h.tick(true, 1000), None);
        assert_eq!(h.tick(true, 1000 + EXPAND_AFTER_MS - 1), None);
        assert_eq!(h.tick(true, 1000 + EXPAND_AFTER_MS), Some(Mode::Expanded));
        assert_eq!(h.tick(true, 5000), None, "no repeat while the cursor stays inside");
    }

    #[test]
    fn a_short_pass_over_the_bar_does_not_expand() {
        let mut h = Hover::default();
        assert_eq!(h.tick(true, 0), None);
        assert_eq!(h.tick(false, 60), None);
        // The timer restarts: 120 ms from the second entry, not from the first.
        assert_eq!(h.tick(true, 100), None);
        assert_eq!(h.tick(true, 100 + EXPAND_AFTER_MS - 1), None);
        assert_eq!(h.tick(true, 100 + EXPAND_AFTER_MS), Some(Mode::Expanded));
    }

    #[test]
    fn bar_collapses_after_the_cursor_stays_outside() {
        let mut h = Hover::default();
        h.tick(true, 0);
        assert_eq!(h.tick(true, EXPAND_AFTER_MS), Some(Mode::Expanded));
        assert_eq!(h.tick(false, 1000), None);
        assert_eq!(h.tick(false, 1000 + COLLAPSE_AFTER_MS - 1), None);
        assert_eq!(h.tick(false, 1000 + COLLAPSE_AFTER_MS), Some(Mode::Collapsed));
    }

    #[test]
    fn coming_back_resets_the_collapse_timer() {
        let mut h = Hover::default();
        h.tick(true, 0);
        h.tick(true, EXPAND_AFTER_MS);
        assert_eq!(h.tick(false, 1000), None);
        assert_eq!(h.tick(true, 1500), None);
        assert_eq!(h.tick(false, 1600), None);
        assert_eq!(h.tick(false, 1600 + COLLAPSE_AFTER_MS - 1), None);
        assert_eq!(h.tick(false, 1600 + COLLAPSE_AFTER_MS), Some(Mode::Collapsed));
    }

    #[test]
    fn open_target_accepts_a_safe_app_path() {
        let ok = |s: &str| open_target(&url(s), 4000);
        assert_eq!(ok("http://127.0.0.1:4000/__open?to=%2F").as_deref(), Some("/"));
        assert_eq!(ok("http://127.0.0.1:4000/__open?to=%2Fenv-1%2Fthread-2").as_deref(), Some("/env-1/thread-2"));
        assert_eq!(ok("http://127.0.0.1:4000/__open?to=/settings%3Fa%3D1").as_deref(), Some("/settings?a=1"));
    }

    #[test]
    fn open_target_rejects_other_urls_and_unsafe_paths() {
        let bad = |s: &str| assert_eq!(open_target(&url(s), 4000), None, "{s}");
        bad("http://127.0.0.1:4000/mini");
        bad("http://127.0.0.1:4000/__open");
        bad("http://127.0.0.1:4000/__open?x=%2F");
        bad("http://127.0.0.1:4000/__open?to=%2F%2Fevil.com");
        bad("http://127.0.0.1:4000/__open?to=http%3A%2F%2Fevil.com");
        bad("http://127.0.0.1:4000/__open?to=http%3A");
        bad("http://127.0.0.1:4000/__open?to=settings");
        bad("http://127.0.0.1:4000/__open?to=");
        bad("http://127.0.0.1:4000/__open?to=%2F%5Cevil.com");
        bad("http://127.0.0.1:4000/__open?to=%2Fa%0Ab");
        bad("http://127.0.0.1:4000/__open?to=%2Fa%00b");
        bad("http://127.0.0.1:4001/__open?to=%2F");
        bad("http://localhost:4000/__open?to=%2F");
        bad("https://127.0.0.1:4000/__open?to=%2F");
        bad("about:blank");
    }

    #[test]
    fn app_path_rules() {
        assert!(is_safe_app_path("/"));
        assert!(is_safe_app_path("/a b/c?d=e#f"));
        for bad in ["", "a", "//evil", "http:", "https://x", "javascript:alert(1)", "/\\evil", "/a\tb", "/a\u{7f}b"] {
            assert!(!is_safe_app_path(bad), "{bad:?}");
        }
        assert!(!is_safe_app_path(&format!("/{}", "a".repeat(MAX_OPEN_PATH))));
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("orbit-mini-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn setting_defaults_off_and_round_trips() {
        let dir = temp_dir("roundtrip");
        assert!(!read_enabled(&dir), "no folder: default off (ADR-108)");
        write_enabled(&dir, true).unwrap();
        assert!(read_enabled(&dir), "a stored value wins");
        write_enabled(&dir, false).unwrap();
        assert!(!read_enabled(&dir));
        assert!(!dir.join("mini-bar.json.tmp").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_broken_settings_file_means_off() {
        let dir = temp_dir("corrupt");
        std::fs::create_dir_all(&dir).unwrap();
        for text in ["", "not json", "{", "[]", "{\"enabled\":\"no\"}", "{\"other\":false}"] {
            std::fs::write(dir.join(SETTINGS_FILE), text).unwrap();
            assert!(!read_enabled(&dir), "{text:?}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
