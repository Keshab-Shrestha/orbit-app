//! ADR-108. The dropdown panel under the menu-bar icon. It is a normal window: no title bar, on top, on all Spaces, and clear
//! around a rounded card that the page draws. The page stays loaded while the window is hidden, so its title keeps the badge current.
//! Geometry, the blur guard and the click rules are pure and take the time as milliseconds, so a test needs no clock.
use crate::{Running, mini, window};
use std::{
    sync::{Mutex, OnceLock, atomic::Ordering},
    time::{Duration, Instant},
};
use tauri::{AppHandle, LogicalPosition, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

pub const LABEL: &str = "panel";
/// The window size. It holds the card and a clear margin for the shadow of the card.
const SIZE: (f64, f64) = (384.0, 520.0);
/// The clear margin around the card (the page draws the card inside it).
const SHADOW_MARGIN: f64 = 12.0;
/// The card keeps this distance from the edge of the work area.
const EDGE_GAP: f64 = 8.0;
/// The gap between the icon and the top of the card.
const ICON_GAP: f64 = 4.0;
/// A tray click takes the focus from the panel. Blur in this time after the panel shows does not hide it.
const BLUR_GUARD_MS: u64 = 200;
/// A tray click on a shown panel first blurs it, and the blur hides it. A click this soon after such a hide means "close", not "open".
const REOPEN_GUARD_MS: u64 = 300;
/// The main window loads its first page through a one-time URL. The panel waits so that it finds the session cookie.
const START_DELAY: Duration = Duration::from_millis(2000);
const CLOSE_PATH: &str = "/__close";

// ---- Pure parts. ----

/// The window rectangle for a panel under the icon: the card is centred under the icon, kept 8 px inside the work area,
/// and the window never starts above the work area (below the menu bar).
pub fn panel_rect(icon: mini::Rect, work: mini::Rect, (w, h): (f64, f64)) -> mini::Rect {
    let min_x = work.x + EDGE_GAP - SHADOW_MARGIN;
    let max_x = work.x + work.w - w - EDGE_GAP + SHADOW_MARGIN;
    let x = (icon.x + icon.w / 2.0 - w / 2.0).min(max_x).max(min_x);
    let max_y = work.y + work.h - h - EDGE_GAP + SHADOW_MARGIN;
    let y = (icon.y + icon.h + ICON_GAP - SHADOW_MARGIN).min(max_y).max(work.y);
    mini::Rect { x, y, w, h }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClickAction {
    Show,
    Hide,
}

/// When the panel last showed and last hid by blur. Times are in milliseconds from any fixed start.
#[derive(Debug, Default)]
pub struct PanelState {
    shown_at: Option<u64>,
    blurred_at: Option<u64>,
}

impl PanelState {
    pub const fn new() -> Self {
        Self { shown_at: None, blurred_at: None }
    }

    /// A left click on the tray icon.
    pub fn on_click(&mut self, visible: bool, now_ms: u64) -> ClickAction {
        if visible {
            return ClickAction::Hide;
        }
        if self.blurred_at.is_some_and(|at| now_ms.saturating_sub(at) < REOPEN_GUARD_MS) {
            self.blurred_at = None;
            return ClickAction::Hide;
        }
        ClickAction::Show
    }

    pub fn shown(&mut self, now_ms: u64) {
        self.shown_at = Some(now_ms);
        self.blurred_at = None;
    }

    /// The window lost focus. True when the panel must hide. Blur in the first 200 ms after a show does not count.
    pub fn on_blur(&mut self, visible: bool, now_ms: u64) -> bool {
        let settled = self.shown_at.is_some_and(|at| now_ms.saturating_sub(at) >= BLUR_GUARD_MS);
        if !visible || !settled {
            return false;
        }
        self.blurred_at = Some(now_ms);
        self.shown_at = None;
        true
    }

    /// The panel hid for another reason (Escape, a link, a second click).
    pub fn hidden(&mut self) {
        self.shown_at = None;
    }
}

/// True for the close-link (`http://127.0.0.1:<port>/__close`) that the page asks for when the owner presses Escape.
pub fn is_close_url(url: &Url, port: u16) -> bool {
    window::is_app_origin(url, port) && url.scheme() == "http" && url.path() == CLOSE_PATH
}

// ---- Tauri parts. ----

static STATE: Mutex<PanelState> = Mutex::new(PanelState::new());

fn now_ms() -> u64 {
    static START: OnceLock<Instant> = OnceLock::new();
    u64::try_from(START.get_or_init(Instant::now).elapsed().as_millis()).unwrap_or(u64::MAX)
}

fn state() -> std::sync::MutexGuard<'static, PanelState> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// Build the hidden panel a moment after launch, so that the page loads and keeps the badge current.
pub async fn create_after_launch(app: AppHandle) {
    tokio::time::sleep(START_DELAY).await;
    ensure(&app);
}

/// The panel window. It is built on first need, and only when the app has started.
fn ensure(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(window) = app.get_webview_window(LABEL) {
        return Some(window);
    }
    if app.state::<Running>().quitting.load(Ordering::SeqCst) {
        return None;
    }
    let endpoint = app.state::<Running>().stack.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|s| (s.proxy.url(), s.proxy.port()));
    let (origin, port) = endpoint?;
    match build(app, &origin, port) {
        Ok(window) => Some(window),
        Err(err) => {
            tracing::warn!("cannot open the panel: {err}");
            None
        }
    }
}

fn build(app: &AppHandle, origin: &str, port: u16) -> tauri::Result<WebviewWindow> {
    let url: Url = format!("{origin}/mini?view=panel").parse().map_err(|e| tauri::Error::Anyhow(anyhow::Error::new(e)))?;
    let (w, h) = SIZE;
    let nav = app.clone();
    let titled = app.clone();
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(url))
        .title("Orbit panel")
        .inner_size(w, h)
        .decorations(false)
        // The page draws the rounded card and its shadow. This needs `macos-private-api` (ADR-108).
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .visible(false)
        .focused(false)
        .visible_on_all_workspaces(true)
        .devtools(cfg!(debug_assertions))
        .on_document_title_changed(move |_window, title| crate::tray::on_title(&titled, &title))
        .on_navigation(move |url| {
            if let Some(path) = mini::open_target(url, port) {
                hide(&nav);
                mini::open_in_main(&nav, &path);
                return false;
            }
            if is_close_url(url, port) {
                hide(&nav);
                return false;
            }
            window::allow_navigation(url, port)
        })
        .on_new_window(|url, _features| {
            window::open_external(&url);
            tauri::webview::NewWindowResponse::Deny
        })
        .build()?;
    let handle = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Focused(false) = event {
            let visible = handle.get_webview_window(LABEL).and_then(|w| w.is_visible().ok()).unwrap_or(false);
            if state().on_blur(visible, now_ms())
                && let Some(w) = handle.get_webview_window(LABEL)
            {
                let _ = w.eval("window.dispatchEvent(new Event('orbit-panel-hide'))");
                let _ = w.hide();
            }
        }
    });
    Ok(window)
}

/// A left click on the tray icon: show the panel under the icon, or hide it.
pub fn toggle(app: &AppHandle, icon: &tauri::Rect) {
    let Some(window) = ensure(app) else { return };
    let visible = window.is_visible().unwrap_or(false);
    let now = now_ms();
    let action = state().on_click(visible, now);
    match action {
        ClickAction::Hide => hide(app),
        ClickAction::Show => show(app, &window, icon, now),
    }
}

pub fn open_section(app: &AppHandle, icon: Option<&tauri::Rect>, tab: &str) {
    let Some(panel) = ensure(app) else { return };
    if let Some(icon) = icon {
        show(app, &panel, icon, now_ms());
    } else {
        let _ = panel.center();
        let _ = panel.show();
        let _ = panel.set_focus();
        state().shown(now_ms());
    }
    let script = match tab {
        "approvals" => "window.dispatchEvent(new Event('orbit-panel-approvals'))",
        "activity" => "window.dispatchEvent(new Event('orbit-panel-activity'))",
        _ => "window.dispatchEvent(new Event('orbit-panel-chat'))",
    };
    let _ = panel.eval(script);
}

fn show(app: &AppHandle, window: &WebviewWindow, icon: &tauri::Rect, now_ms: u64) {
    if let Some(at) = placement(app, icon) {
        let _ = window.set_position(LogicalPosition::new(at.x, at.y));
    }
    let _ = window.show();
    let _ = window.set_focus();
    // The page plays its fade-in again.
    let _ = window.eval("window.dispatchEvent(new Event('orbit-panel-show'))");
    state().shown(now_ms);
}

pub fn hide(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.eval("window.dispatchEvent(new Event('orbit-panel-hide'))");
        let _ = window.hide();
    }
    state().hidden();
}

/// The window rectangle in logical pixels, on the monitor that holds the icon.
fn placement(app: &AppHandle, icon: &tauri::Rect) -> Option<mini::Rect> {
    let pos = icon.position.to_physical::<f64>(1.0);
    let size = icon.size.to_physical::<f64>(1.0);
    let monitor = app
        .monitor_from_point(pos.x + size.width / 2.0, pos.y + size.height / 2.0)
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())?;
    let scale = monitor.scale_factor();
    let icon_rect = mini::Rect { x: pos.x / scale, y: pos.y / scale, w: size.width / scale, h: size.height / scale };
    Some(panel_rect(icon_rect, mini::monitor_work_area(&monitor), SIZE))
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORK: mini::Rect = mini::Rect { x: 0.0, y: 24.0, w: 1440.0, h: 876.0 };

    fn icon(x: f64) -> mini::Rect {
        mini::Rect { x, y: 0.0, w: 22.0, h: 24.0 }
    }

    #[test]
    fn the_card_is_centred_under_the_icon() {
        let r = panel_rect(icon(1000.0), WORK, SIZE);
        assert_eq!(r.x, 1011.0 - SIZE.0 / 2.0);
        assert_eq!((r.w, r.h), SIZE);
        // The icon ends at 24 and the work area starts at 24: the window starts there.
        assert_eq!(r.y, 24.0);
    }

    #[test]
    fn the_window_follows_a_low_icon_but_never_starts_above_the_work_area() {
        let low_work = mini::Rect { x: 0.0, y: 0.0, w: 1440.0, h: 900.0 };
        let r = panel_rect(mini::Rect { x: 700.0, y: 40.0, w: 22.0, h: 24.0 }, low_work, SIZE);
        assert_eq!(r.y, 40.0 + 24.0 + ICON_GAP - SHADOW_MARGIN);
        assert!(panel_rect(icon(700.0), low_work, SIZE).y >= low_work.y);
    }

    #[test]
    fn the_card_stays_8_px_inside_the_right_edge() {
        let r = panel_rect(icon(1430.0), WORK, SIZE);
        // The card (window minus the 12 px margin) ends 8 px before the work area ends.
        assert_eq!(r.x + r.w - SHADOW_MARGIN, 1440.0 - EDGE_GAP);
    }

    #[test]
    fn the_card_stays_8_px_inside_the_left_edge_of_a_monitor_that_does_not_start_at_zero() {
        let left = mini::Rect { x: -1920.0, y: 24.0, w: 1920.0, h: 1056.0 };
        let r = panel_rect(mini::Rect { x: -1915.0, y: 0.0, w: 22.0, h: 24.0 }, left, SIZE);
        assert_eq!(r.x + SHADOW_MARGIN, -1920.0 + EDGE_GAP);
    }

    #[test]
    fn the_window_is_pulled_up_on_a_short_work_area() {
        let short = mini::Rect { x: 0.0, y: 24.0, w: 1440.0, h: 400.0 };
        let r = panel_rect(icon(700.0), short, SIZE);
        assert_eq!(r.y, 24.0, "never above the work area, even when the panel is taller than it");
        let mid = mini::Rect { x: 0.0, y: 24.0, w: 1440.0, h: 560.0 };
        let r = panel_rect(mini::Rect { x: 700.0, y: 300.0, w: 22.0, h: 24.0 }, mid, SIZE);
        assert_eq!(r.y + r.h - SHADOW_MARGIN, 24.0 + 560.0 - EDGE_GAP);
    }

    #[test]
    fn a_work_area_narrower_than_the_panel_does_not_panic() {
        let narrow = mini::Rect { x: 0.0, y: 24.0, w: 300.0, h: 800.0 };
        let r = panel_rect(icon(100.0), narrow, SIZE);
        assert_eq!(r.x, EDGE_GAP - SHADOW_MARGIN);
    }

    #[test]
    fn a_click_on_a_hidden_panel_shows_it_and_a_click_on_a_shown_panel_hides_it() {
        let mut s = PanelState::new();
        assert_eq!(s.on_click(false, 1000), ClickAction::Show);
        s.shown(1000);
        assert_eq!(s.on_click(true, 5000), ClickAction::Hide);
    }

    #[test]
    fn blur_in_the_first_200_ms_is_ignored() {
        let mut s = PanelState::new();
        s.shown(1000);
        assert!(!s.on_blur(true, 1000));
        assert!(!s.on_blur(true, 1000 + BLUR_GUARD_MS - 1));
        assert!(s.on_blur(true, 1000 + BLUR_GUARD_MS));
    }

    #[test]
    fn blur_of_a_hidden_panel_or_of_one_that_never_showed_does_nothing() {
        let mut s = PanelState::new();
        assert!(!s.on_blur(true, 99_999));
        s.shown(0);
        assert!(!s.on_blur(false, 5000));
    }

    #[test]
    fn the_tray_click_that_follows_a_blur_closes_and_does_not_reopen() {
        let mut s = PanelState::new();
        s.shown(0);
        assert!(s.on_blur(true, 4000));
        assert_eq!(s.on_click(false, 4000 + REOPEN_GUARD_MS - 1), ClickAction::Hide);
        // The guard is used once. The next click opens the panel.
        assert_eq!(s.on_click(false, 4100), ClickAction::Show);
    }

    #[test]
    fn a_click_long_after_a_blur_opens_the_panel_again() {
        let mut s = PanelState::new();
        s.shown(0);
        assert!(s.on_blur(true, 4000));
        assert_eq!(s.on_click(false, 4000 + REOPEN_GUARD_MS), ClickAction::Show);
    }

    #[test]
    fn showing_again_clears_the_reopen_guard() {
        let mut s = PanelState::new();
        s.shown(0);
        assert!(s.on_blur(true, 1000));
        s.shown(1100);
        s.hidden();
        assert_eq!(s.on_click(false, 1200), ClickAction::Show);
    }

    #[test]
    fn close_url_is_the_proxy_origin_and_the_close_path_only() {
        let close = |s: &str| is_close_url(&s.parse().unwrap(), 4000);
        assert!(close("http://127.0.0.1:4000/__close"));
        assert!(!close("http://127.0.0.1:4000/__open?to=%2F"));
        assert!(!close("http://127.0.0.1:4000/__close/x"));
        assert!(!close("http://127.0.0.1:4001/__close"));
        assert!(!close("https://127.0.0.1:4000/__close"));
        assert!(!close("http://localhost:4000/__close"));
    }
}
