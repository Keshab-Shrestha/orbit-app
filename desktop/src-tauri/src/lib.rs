#![cfg(all(target_os = "macos", not(feature = "portable-shell")))]
//! Orbit.app: a native Mac window around the Orbit web app.
//! Launch: start the sidecar (bundled Node) and the proxy, sign the window in with a one-time entry URL, open it.
//! Quit: stop the proxy, then the sidecar and its process group.
mod engine;
mod releases;
mod launch;
mod companion;
mod plugin_scan;
mod mac_plan;
mod shared_skills;
mod computer_approval;
mod driver_install;
mod menu;
mod mini;
mod instant;
mod native;
mod panel;
mod http_smoke;
mod smoke;
mod tray;
mod window;

use std::{
    process::ExitCode,
    sync::{Mutex, atomic::{AtomicBool, Ordering}},
};
use tauri::{AppHandle, Manager, RunEvent};

/// Shared app state. The stack is `None` before the launch ends and after the shutdown.
pub struct Running {
    pub stack: Mutex<Option<launch::Stack>>,
    pub quitting: AtomicBool,
    pub data: std::path::PathBuf,
}

pub fn main() -> ExitCode {
    let data = match launch::data_dir() {
        Ok(d) => d,
        Err(err) => {
            eprintln!("orbit: {err:#}");
            return ExitCode::FAILURE;
        }
    };
    let smoke = std::env::var_os("ORBIT_HEADLESS_SMOKE").is_some_and(|v| v == "1");
    init_logging(&data, smoke);
    let supervisor = std::env::args_os().any(|arg| arg == "--engine");
    if supervisor || std::env::args_os().any(|arg| arg == "--engine-runtime") {
        let result=tokio::runtime::Runtime::new().map_err(anyhow::Error::from)
            .and_then(|runtime| if supervisor {
                runtime.block_on(engine::supervise())
            } else {
                runtime.block_on(engine::run(&data))
            });
        if let Err(err)=result {
            eprintln!("Orbit Engine: {err:#}");
            return ExitCode::FAILURE;
        }
        return ExitCode::SUCCESS;
    }
    if smoke { run_smoke(&data) } else { run_app(data) }
}

fn init_logging(data: &std::path::Path, to_stderr: bool) {
    use std::os::unix::fs::OpenOptionsExt;
    use tracing_subscriber::EnvFilter;
    let filter = EnvFilter::try_from_env("ORBIT_LOG").unwrap_or_else(|_| EnvFilter::new("info"));
    let dir = launch::log_dir(data);
    let file = std::fs::create_dir_all(&dir).ok().and_then(|()| {
        std::fs::OpenOptions::new().create(true).append(true).mode(0o600).open(dir.join("app.log")).ok()
    });
    let builder = tracing_subscriber::fmt().with_env_filter(filter).with_ansi(false);
    match file {
        Some(file) if !to_stderr => {
            let file = Mutex::new(file);
            let _ = builder.with_writer(file).try_init();
        }
        _ => {
            let _ = builder.with_writer(std::io::stderr).try_init();
        }
    }
}

fn run_smoke(data: &std::path::Path) -> ExitCode {
    let runtime = match tokio::runtime::Runtime::new() {
        Ok(r) => r,
        Err(err) => {
            eprintln!("SMOKE FAILED: runtime: {err}");
            return ExitCode::FAILURE;
        }
    };
    runtime.block_on(async {
        let stack = match launch::start(data).await {
            Ok(s) => s,
            Err(err) => {
                eprintln!("SMOKE FAILED: launch: {err:#}");
                return ExitCode::FAILURE;
            }
        };
        // Stop on SIGTERM or SIGINT too, so a killed smoke run leaves no Node behind.
        let outcome = tokio::select! {
            r = smoke::run(&stack) => r,
            () = shutdown_signal() => Err(anyhow::anyhow!("interrupted")),
            msg = stack.proxy.sidecar_exit() => Err(anyhow::anyhow!(msg)),
        };
        let url = stack.url();
        stack.shutdown().await;
        match outcome {
            Ok(()) => {
                println!("SMOKE OK {url}");
                ExitCode::SUCCESS
            }
            Err(err) => {
                eprintln!("SMOKE FAILED: {err:#}");
                ExitCode::FAILURE
            }
        }
    })
}

async fn shutdown_signal() {
    use tokio::signal::unix::{SignalKind, signal};
    let (Ok(mut term), Ok(mut int)) = (signal(SignalKind::terminate()), signal(SignalKind::interrupt())) else {
        return std::future::pending().await;
    };
    tokio::select! { _ = term.recv() => {}, _ = int.recv() => {} }
}

fn run_app(data: std::path::PathBuf) -> ExitCode {
    let mut context = tauri::generate_context!();
    let preview = std::env::var_os("ORBIT_RELEASE_PREVIEW").is_some();
    let preview_bundle = std::env::current_exe().is_ok_and(|p|p.ends_with("Orbit Preview.app/Contents/MacOS/orbit"));
    if preview || preview_bundle {
        if !preview || !preview_bundle || !data.starts_with("/private/tmp") || data.file_name().is_none_or(|s|s!="profile") {
            return ExitCode::FAILURE;
        }
        context.config_mut().identifier = "dev.orbit.preview".into();
    }
    if std::env::var_os("ORBIT_STUDIO_RUN").is_some()
        && (!cfg!(debug_assertions) || context.config().identifier != "dev.orbit.lab")
    {
        eprintln!("Studio requires a dedicated Lab shell.");
        return ExitCode::FAILURE;
    }
    let built = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![releases::release_center, instant::instant_command, mac_plan::mac_plan, shared_skills::shared_skills, plugin_scan::project_apps, plugin_scan::plugin_scan, plugin_scan::plugin_account, companion::companion_voice_state, companion::companion_visibility])
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| window::show_main(app)))
        .plugin(tauri_plugin_window_state::Builder::default().with_denylist(&[mini::LABEL, panel::LABEL]).build())
        .plugin(tauri_plugin_dialog::init())
        .manage(mac_plan::Plans::default())
        .manage(companion::Companion::default())
        .manage(Running { stack: Mutex::new(None), quitting: AtomicBool::new(false), data })
        .menu(menu::build)
        .on_menu_event(menu::on_event)
        .setup(|app| {
            companion::restore(app.handle());
            // ADR-108. The Orbit item in the menu bar. A failure leaves the app without it, not without a window.
            if let Err(err) = tray::install(app.handle()) {
                tracing::warn!("cannot add the menu bar item: {err}");
            }
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move { window::launch(handle.clone()).await });
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                shutdown_signal().await;
                request_quit(&handle);
            });
            Ok(())
        })
        .build(context);
    let app = match built {
        Ok(app) => app,
        Err(err) => {
            eprintln!("orbit: cannot start the window system: {err}");
            return ExitCode::FAILURE;
        }
    };
    app.run(|app, event| match event {
        // Window close hides the window (see window.rs). An exit request here is a real quit: Dock menu, Cmd+Q.
        RunEvent::ExitRequested { .. } => app.state::<Running>().quitting.store(true, Ordering::SeqCst),
        RunEvent::Exit => stop_stack(app),
        RunEvent::Reopen { .. } => window::show_main(app),
        _ => {}
    });
    ExitCode::SUCCESS
}

/// Quit as the Quit menu item does.
pub fn request_quit(app: &AppHandle) {
    app.state::<Running>().quitting.store(true, Ordering::SeqCst);
    app.exit(0);
}

fn stop_stack(app: &AppHandle) {
    app.state::<companion::Companion>().stop();
    let stack = app.state::<Running>().stack.lock().unwrap_or_else(|e| e.into_inner()).take();
    if let Some(stack) = stack {
        tauri::async_runtime::block_on(stack.shutdown());
    }
}
