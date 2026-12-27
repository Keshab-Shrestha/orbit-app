//! ADR-108. The Orbit item in the Mac menu bar. A left click opens the panel. A right click opens a small menu.
//! The badge (the number of threads that need the owner) comes from the title of the panel page. It needs no IPC.
use crate::{Running, mini, panel, window};
use std::sync::{
    OnceLock,
    atomic::{AtomicU32, Ordering},
};
use tauri::{
    AppHandle, Manager, Wry,
    image::Image,
    menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

const ID: &str = "orbit-tray";
const OPEN_ID: &str = "tray-open";
const BAR_ID: &str = "tray-floating-bar";
const COMPANION_ID: &str = "tray-desktop-companion";
const BACKGROUND_ID: &str = "tray-background";
static RUNNING_COUNT: AtomicU32 = AtomicU32::new(NO_BADGE);
const QUIT_ID: &str = "tray-quit";
/// Raw RGBA pixels of `icons/tray/tray@2x.png`. The script `scripts/make-tray-icon.mjs` writes both. It is a template image: macOS tints it.
const ICON: &[u8] = include_bytes!("../icons/tray/tray@2x.rgba");
const ICON_PX: u32 = 44;
const NO_BADGE: u32 = u32::MAX;
const MAX_BADGE: u32 = 99;

// ---- Pure parts: the title of the page. ----

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Telegram {
    On,
    Off,
    Error,
}

/// What the page tells in its title: `Orbit|<needs you>|<running>|<on, off or error>`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Status {
    pub needs_you: u32,
    pub running: u32,
    pub telegram: Telegram,
}

pub fn parse_status_title(title: &str) -> Option<Status> {
    let mut parts = title.split('|');
    if parts.next()? != "Orbit" {
        return None;
    }
    let needs_you = parts.next()?.parse().ok()?;
    let running = parts.next()?.parse().ok()?;
    let telegram = match parts.next()? {
        "on" => Telegram::On,
        "off" => Telegram::Off,
        "error" => Telegram::Error,
        _ => return None,
    };
    parts.next().is_none().then_some(Status { needs_you, running, telegram })
}

/// The text next to the icon: a space and the number, nothing for zero, `99+` above 99.
pub fn badge_text(needs_you: u32) -> Option<String> {
    match needs_you {
        0 => None,
        n if n > MAX_BADGE => Some(format!(" {MAX_BADGE}+")),
        n => Some(format!(" {n}")),
    }
}

// ---- Tauri parts. ----

static BAR_ITEM: OnceLock<CheckMenuItem<Wry>> = OnceLock::new();
static BADGE: AtomicU32 = AtomicU32::new(NO_BADGE);

/// Put the Orbit item in the menu bar. Called once at setup.
pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, OPEN_ID, "Open Orbit", true, None::<&str>)?;
    let on = mini::read_enabled(&app.state::<Running>().data);
    let bar = CheckMenuItem::with_id(app, BAR_ID, "Show Floating Bar", true, on, None::<&str>)?;
    let companion = MenuItem::with_id(app, COMPANION_ID, "Desktop Companion", true, None::<&str>)?;
    let background = MenuItem::with_id(app, BACKGROUND_ID, "Hide Workspace and Keep Engine Running", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, QUIT_ID, if crate::engine::attached() {"Quit Interface"} else {"Stop Engine and Quit…"}, true, None::<&str>)?;
    let menu = if crate::engine::attached() {
        Menu::with_items(app,&[&open,&background,&quit])?
    } else {
        Menu::with_items(app, &[&open, &background, &bar, &companion, &PredefinedMenuItem::separator(app)?, &quit])?
    };
    let _ = BAR_ITEM.set(bar);
    TrayIconBuilder::with_id(ID)
        .icon(Image::new(ICON, ICON_PX, ICON_PX))
        .icon_as_template(true)
        .tooltip("Orbit · Quick Chat and approvals")
        .menu(&menu)
        // A left click opens the panel. A right click (or ctrl-click) shows the menu.
        .show_menu_on_left_click(false)
        .on_menu_event(on_menu_event)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } = event {
                if crate::engine::attached() {window::show_main(tray.app_handle());} else {panel::toggle(tray.app_handle(), &rect);}
            }
        })
        .build(app)?;
    Ok(())
}

pub fn open_panel(app: &AppHandle, tab: &str) {
    let rect = app.tray_by_id(ID).and_then(|tray| tray.rect().ok().flatten());
    if crate::engine::attached() {
        window::show_main(app);
    } else {
        panel::open_section(app, rect.as_ref(), tab);
    }
}

fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    match event.id().as_ref() {
        OPEN_ID => window::show_main(app),
        BAR_ID => mini::toggle(app),
        COMPANION_ID => crate::companion::toggle(app),
        BACKGROUND_ID => {
            if let Some(window) = app.get_webview_window("main") { let _ = window.hide(); }
        }
        QUIT_ID if crate::engine::attached() => crate::request_quit(app),
        QUIT_ID => {
            use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
            let count = RUNNING_COUNT.load(Ordering::SeqCst);
            let summary = if count == NO_BADGE { "Run count unavailable.".to_string() } else { format!("Last reported running chats: {count}.") };
            let handle = app.clone();
            app.dialog().message(format!("{summary} Active jobs may be interrupted. Schedules and phone access will stop until Orbit opens again."))
                .title("Stop Orbit Engine?")
                .buttons(MessageDialogButtons::OkCancelCustom("Stop and Quit".into(), "Cancel".into()))
                .show(move |confirmed| { if confirmed { crate::request_quit(&handle); } });
        }
        _ => {}
    }
}

/// The floating bar was turned on or off somewhere else (the View menu): keep the check mark here in step.
pub fn sync_floating_bar(on: bool) {
    if let Some(item) = BAR_ITEM.get() {
        let _ = item.set_checked(on);
    }
}

/// The page changed its title. Show the number of waiting threads next to the icon.
pub fn on_title(app: &AppHandle, title: &str) {
    let Some(status) = parse_status_title(title) else { return };
    RUNNING_COUNT.store(status.running, Ordering::SeqCst);
    if BADGE.swap(status.needs_you, Ordering::SeqCst) == status.needs_you {
        return;
    }
    if let Some(tray) = app.tray_by_id(ID) {
        let _ = tray.set_title(badge_text(status.needs_you));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_status_title() {
        assert_eq!(parse_status_title("Orbit|2|1|on"), Some(Status { needs_you: 2, running: 1, telegram: Telegram::On }));
        assert_eq!(parse_status_title("Orbit|0|0|off"), Some(Status { needs_you: 0, running: 0, telegram: Telegram::Off }));
        assert_eq!(parse_status_title("Orbit|10|3|error").map(|s| s.telegram), Some(Telegram::Error));
    }

    #[test]
    fn rejects_any_other_title() {
        for bad in [
            "", "Orbit", "Orbit panel", "Orbit|1|1", "Orbit|1|1|on|x", "orbit|1|1|on", "Orbit|-1|1|on", "Orbit|a|1|on",
            "Orbit|1|b|on", "Orbit|1|1|ON", "Orbit|1|1|", "Orbit||1|on", "Orbit|1.5|1|on", "Orbit|1|1|on|", "Other|1|1|on",
        ] {
            assert_eq!(parse_status_title(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn the_badge_is_a_space_and_a_number() {
        assert_eq!(badge_text(0), None);
        assert_eq!(badge_text(1).as_deref(), Some(" 1"));
        assert_eq!(badge_text(2).as_deref(), Some(" 2"));
        assert_eq!(badge_text(99).as_deref(), Some(" 99"));
        assert_eq!(badge_text(100).as_deref(), Some(" 99+"));
        assert_eq!(badge_text(u32::MAX - 1).as_deref(), Some(" 99+"));
    }

    #[test]
    fn the_icon_bytes_match_the_size() {
        assert_eq!(ICON.len(), (ICON_PX * ICON_PX * 4) as usize);
    }
}
