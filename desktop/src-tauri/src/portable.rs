use anyhow::{Context, ensure};
use orbit_proxy::{
    Handle,
    config::{Config, SidecarMode},
    enter::random_hex,
    sidecar::SpawnConfig,
};
use std::{
    path::{Path, PathBuf},
    process::ExitCode,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder, async_runtime};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

const WINDOW: &str = "workspace";

async fn start(resources: &Path, profile: &Path) -> anyhow::Result<Handle> {
    let node = resources.join(if cfg!(windows) { "node.exe" } else { "node" });
    let sidecar_dir = resources.join("sidecar");
    let entry = PathBuf::from("dist/bin.mjs");
    ensure!(
        node.is_file()
            && sidecar_dir.join(&entry).is_file()
            && sidecar_dir.join("dist/client/index.html").is_file(),
        "Orbit's bundled runtime is incomplete. Reinstall Orbit."
    );
    orbit_proxy::run_web(Config {
        listen: ([127, 0, 0, 1], 0).into(),
        sidecar: SidecarMode::Spawn(SpawnConfig {
            node: node.to_str().context("Invalid runtime path")?.to_owned(),
            sidecar_dir,
            entry,
            bootstrap_token: Some(random_hex()?),
            log_path: profile.join("sidecar.log"),
            data_dir: profile.to_owned(),
        }),
    })
    .await
}

async fn check(engine: &Handle) -> anyhow::Result<()> {
    let cookie = crate::http_smoke::check(engine).await?;
    crate::http_smoke::check_agents(engine, &cookie).await
}

fn external(url: &Url) {
    if !matches!(url.scheme(), "http" | "https")
        || url.username() != ""
        || url.password().is_some()
        || matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
    {
        return;
    }
    #[cfg(windows)]
    let opener = "explorer.exe";
    #[cfg(target_os = "linux")]
    let opener = "xdg-open";
    #[cfg(target_os = "macos")]
    let opener = "/usr/bin/open";
    let _ = std::process::Command::new(opener).arg(url.as_str()).spawn();
}

fn open(app: &AppHandle, engine: &Handle, probe: Option<Arc<AtomicBool>>) -> anyhow::Result<()> {
    let entry = Url::parse(&engine.enter_url()?.context("Missing Orbit session")?)?;
    let origin = entry.origin();
    let mut window = WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::External(entry))
        .title("Orbit")
        .initialization_script(
            "Object.defineProperty(window, '__ORBIT_PORTABLE_DESKTOP__', {value: true});",
        )
        .inner_size(1280., 800.)
        .min_inner_size(960., 640.)
        .on_navigation(move |url| {
            if url.origin() == origin || url.as_str() == "about:blank" {
                return true;
            }
            external(url);
            false
        })
        .on_new_window(|url, _| {
            external(&url);
            tauri::webview::NewWindowResponse::Deny
        });
    if let Some(ready) = probe {
        window = window
            .incognito(true)
            .initialization_script(
                r#"
                const ready = setInterval(async () => {
                    if (!document.querySelector('html[data-orbit-mac] :is(main, [role="main"])')) return;
                    if (!getComputedStyle(document.documentElement).getPropertyValue('--orbit-chat-gold').trim()) return;
                    clearInterval(ready);
                    const response = await fetch('/orbit/api/agents');
                    if (response.ok && Array.isArray((await response.json()).items)) {
                        document.title = 'Orbit desktop smoke passed';
                    }
                }, 250);
            "#,
            )
            .on_document_title_changed(move |window, title| {
                if title == "Orbit desktop smoke passed" {
                    ready.store(true, Ordering::Release);
                    window.app_handle().exit(0);
                }
            });
        let timeout = app.clone();
        async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(60)).await;
            timeout.exit(1);
        });
    }
    window.build()?;
    Ok(())
}

fn run() -> anyhow::Result<i32> {
    let smoke = std::env::args_os()
        .nth(1)
        .is_some_and(|a| a == "--smoke-test");
    let temporary = smoke.then(tempfile::tempdir).transpose()?;
    let profile = match &temporary {
        Some(temp) => temp.path().to_owned(),
        None => {
            let path = std::env::var_os("ORBIT_WEB_HOME")
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
                .or_else(|| std::env::home_dir().map(|p| p.join(".orbit-web")))
                .context("Unable to locate your Orbit profile")?;
            ensure!(
                path.is_absolute(),
                "ORBIT_WEB_HOME must be an absolute path"
            );
            path
        }
    };
    let mut builder = tauri::Builder::default();
    if !smoke {
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, _, _| {
                if let Some(window) = app.get_webview_window(WINDOW) {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }))
            .plugin(tauri_plugin_window_state::Builder::default().build());
    }
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .build(tauri::generate_context!())?;
    let handle = app.handle().clone();
    let resources = handle.path().resource_dir()?.join("engine");
    let ready = Arc::new(AtomicBool::new(false));
    let probe = smoke.then(|| ready.clone());
    let startup = async_runtime::spawn(async move {
        let engine = match start(&resources, &profile).await {
            Ok(engine) => engine,
            Err(error) => {
                eprintln!("Cannot start Orbit: {error:#}");
                if !smoke {
                    handle
                        .dialog()
                        .message(format!("{error}\n\nProfile: {}", profile.display()))
                        .kind(MessageDialogKind::Error)
                        .title("Cannot start Orbit")
                        .blocking_show();
                }
                handle.exit(1);
                return None;
            }
        };
        let died = engine.sidecar_exit();
        let host = handle.clone();
        async_runtime::spawn(async move {
            let _ = died.await;
            if !smoke {
                host.dialog()
                    .message("The local service stopped. Reopen Orbit to reconnect.")
                    .kind(MessageDialogKind::Error)
                    .title("Orbit")
                    .blocking_show();
            }
            host.exit(1);
        });
        let result = async {
            if smoke {
                check(&engine).await?;
            }
            open(&handle, &engine, probe)
        }
        .await;
        if let Err(error) = result {
            eprintln!("Cannot open Orbit: {error:#}");
            if !smoke {
                handle.dialog().message("Orbit could not open its workspace. Check the system webview installation.")
                    .kind(MessageDialogKind::Error).title("Orbit").blocking_show();
            }
            handle.exit(1);
        }
        Some(engine)
    });
    let exit = app.run_return(|_, _| {});
    async_runtime::block_on(async {
        if let Some(engine) = startup.await? {
            engine.shutdown().await;
        }
        Ok::<_, anyhow::Error>(())
    })?;
    ensure!(
        !smoke || ready.load(Ordering::Acquire),
        "Desktop did not finish rendering or sign in"
    );
    Ok(exit)
}

pub fn main() -> ExitCode {
    #[cfg(all(target_os = "macos", feature = "portable-shell"))]
    if let Some(path) = std::env::var_os("ORBIT_STAGED_ENGINE") {
        return match async_runtime::block_on(async {
            let temp = tempfile::tempdir()?;
            let engine = start(Path::new(&path), temp.path()).await?;
            let result = check(&engine).await;
            engine.shutdown().await;
            result
        }) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("{error:#}");
                ExitCode::FAILURE
            }
        };
    }
    match run() {
        Ok(0) => ExitCode::SUCCESS,
        Ok(_) => ExitCode::FAILURE,
        Err(error) => {
            eprintln!("Orbit: {error:#}");
            ExitCode::FAILURE
        }
    }
}
