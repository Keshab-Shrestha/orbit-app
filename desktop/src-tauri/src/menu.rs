//! The Mac menu bar: Orbit, Edit, View, Window, Help.
use crate::Running;
use tauri::{
    AppHandle, Manager, Wry,
    menu::{AboutMetadata, HELP_SUBMENU_ID, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu, WINDOW_SUBMENU_ID},
};

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let about = PredefinedMenuItem::about(
        app,
        Some("About Orbit"),
        Some(AboutMetadata { name: Some("Orbit".into()), version: Some(env!("CARGO_PKG_VERSION").into()), ..Default::default() }),
    )?;
    let settings = MenuItem::with_id(app, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?;
    let quit = MenuItem::with_id(app, "quit", "Quit Orbit", true, Some("CmdOrCtrl+Q"))?;
    let orbit = Submenu::with_items(
        app,
        "Orbit",
        true,
        &[
            &about,
            &PredefinedMenuItem::separator(app)?,
            &settings,
            &MenuItem::with_id(app, "computer-halt", "Halt Computer Session", true, None::<&str>)?,
            &MenuItem::with_id(app, "computer-driver", "Install Computer Driver…", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let reload = MenuItem::with_id(app, "reload", "Reload", true, Some("CmdOrCtrl+R"))?;
    let mini_bar = crate::mini::menu_item(app)?;
    let companion = MenuItem::with_id(app, crate::companion::MENU_ID, "Desktop Companion", true, None::<&str>)?;
    let view = Submenu::with_items(app, "View", true, &[&reload, &mini_bar, &companion, &PredefinedMenuItem::fullscreen(app, None)?])?;
    if cfg!(debug_assertions) {
        view.append(&MenuItem::with_id(app, "devtools", "Developer Tools", true, Some("CmdOrCtrl+Alt+I"))?)?;
    }
    let window = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;
    let logs = MenuItem::with_id(app, "logs", "Show Logs in Finder", true, None::<&str>)?;
    let help = Submenu::with_id_and_items(app, HELP_SUBMENU_ID, "Help", true, &[&logs])?;
    Menu::with_items(app, &[&orbit, &edit, &view, &window, &help])
}

pub fn on_event(app: &AppHandle, event: MenuEvent) {
    let window = app.get_webview_window("main");
    match event.id().as_ref() {
        "quit" => crate::request_quit(app),
        "computer-halt" => {
            let hub = app.state::<Running>().stack.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|s| s.proxy.computer_hub());
            if let Some(hub) = hub {
                tauri::async_runtime::spawn(async move {
                    let _ = hub.halt(None, "native_menu").await;
                });
            }
        }
        "computer-driver" => crate::driver_install::run_menu(app.clone()),
        // Same-origin route change; the page keeps its session.
        "settings" => {
            if let Some(w) = &window {
                let _ = w.eval("location.assign('/settings')");
                crate::window::show_main(app);
            }
        }
        // ADR-107. The bar opens or closes at once.
        crate::mini::MENU_ID => crate::mini::toggle(app),
        crate::companion::MENU_ID => crate::companion::toggle(app),
        "reload" => {
            if let Some(w) = &window {
                let _ = w.eval("location.reload()");
            }
        }
        #[cfg(debug_assertions)]
        "devtools" => {
            if let Some(w) = &window {
                w.open_devtools();
            }
        }
        "logs" => {
            let dir = crate::launch::log_dir(&app.state::<Running>().data);
            let _ = std::process::Command::new("/usr/bin/open").arg(dir).spawn();
        }
        _ => {}
    }
}
