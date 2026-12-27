//! orbit-proxy: a loopback proxy in front of the Orbit Node sidecar (ADR-001).
//! M0 forwards everything. The [`handler::LocalHandler`] hook is where Rust takes calls over later.
pub mod api;
pub mod computer;
pub mod config;
pub mod enter;
pub mod forward;
pub mod handler;
pub mod headers;
pub mod native;
mod phone;
pub mod sidecar;
pub mod state;
pub mod upstream;
pub mod usage;
pub mod ws;
#[cfg(windows)]
mod windows_job;

use anyhow::Context;
use axum::Router;
use config::{Config, SidecarMode};
use sidecar::Sidecar;
use state::ProxyState;
use std::{future::Future, sync::Arc, time::Duration};
use tokio::net::TcpListener;
use upstream::Upstream;

/// How long open connections get to finish after a shutdown signal.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(3);

/// Open the data file for `/orbit/api`: `ORBIT_DATA_DIR`, else the data dir of the spawned sidecar.
/// With neither, the data routes answer 503. A file that does not open does not stop the app.
fn api_state(config: &Config) -> api::ApiState {
    let spawn_dir = match &config.sidecar {
        SidecarMode::Spawn(spawn) => Some(spawn.data_dir.as_path()),
        SidecarMode::Url(_) => None,
    };
    match api::data_dir(spawn_dir) {
        Some(dir) => api::ApiState::open(&dir),
        None => api::ApiState::unavailable(),
    }
}

pub fn router(state: ProxyState) -> Router {
    let mut router = Router::new();
    if state.enter.is_some() {
        router = router.route(enter::ENTER_PATH, axum::routing::get(enter::handle));
    }
    router
        .route(native::NATIVE_PATH, axum::routing::get(native::handle))
        .route(computer::COMPUTER_PATH, axum::routing::get(computer::web::handle))
        .nest(api::PREFIX, api::routes(state.clone()))
        .fallback(forward::handle)
        .with_state(state)
}

/// Serve until `shutdown` resolves. The listener must be loopback.
pub async fn serve(listener: TcpListener, mut state: ProxyState, shutdown: impl Future<Output = ()> + Send + 'static) -> anyhow::Result<()> {
    anyhow::ensure!(listener.local_addr()?.ip().is_loopback(), "listener is not loopback");
    let (shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);
    state.shutdown = Some(shutdown_rx);
    let phone = state.phone.clone();
    let signal = async move {
        shutdown.await;
        let _ = shutdown_tx.send(true);
        if let Some(phone) = phone {
            phone.shutdown().await;
        }
    };
    axum::serve(listener, router(state)).with_graceful_shutdown(signal).await.context("server error")
}

/// Run the proxy as configured. Returns when a signal arrives or the sidecar dies.
fn engine_lease(config: &Config) -> anyhow::Result<Option<std::fs::File>> {
    let SidecarMode::Spawn(spawn) = &config.sidecar else { return Ok(None) };
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.recursive(true).create(&spawn.data_dir)?;
    let lease = std::fs::OpenOptions::new().read(true).write(true).create(true).truncate(false)
        .open(spawn.data_dir.join("engine.lock"))?;
    lease.try_lock().context("Cannot claim this Orbit profile. Check whether its engine is already running.")?;
    Ok(Some(lease))
}

pub async fn run(config: Config) -> anyhow::Result<()> {
    let native = cfg!(unix);
    let _lease = engine_lease(&config)?;
    let listener = TcpListener::bind(config.listen).await.with_context(|| format!("bind {}", config.listen))?;
    let hub = computer::ComputerHub::new();
    let (upstream, mut sidecar, _socket): (Upstream, Option<Sidecar>, Option<computer::ComputerSocket>) = match &config.sidecar {
        SidecarMode::Url(url) => (Upstream::parse_loopback(url)?, None, None),
        SidecarMode::Spawn(spawn) => {
            let (s, socket) = start_engine(spawn, &hub, native).await?;
            (s.upstream.clone(), Some(s), socket)
        }
    };
    tracing::info!(listen = %listener.local_addr()?, sidecar = upstream.authority(), "orbit-proxy ready");
    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();
    let state = ProxyState::new(upstream, Vec::new()).with_api(api_state(&config)).with_computer(hub).with_usage();
    let server = tokio::spawn(serve(listener, state, async {
        let _ = stop_rx.await;
    }));
    let outcome = tokio::select! {
        () = signal() => Ok(()),
        status = async { match sidecar.as_mut() { Some(s) => s.exited().await.ok(), None => std::future::pending().await } } => {
            Err(anyhow::anyhow!("sidecar exited unexpectedly: {status:?}"))
        }
    };
    tracing::info!("shutting down");
    let _ = stop_tx.send(());
    let _ = tokio::time::timeout(SHUTDOWN_GRACE, server).await;
    if let Some(mut s) = sidecar {
        s.stop().await;
    }
    outcome
}

#[cfg(windows)]
async fn signal() {
    let _ = tokio::signal::ctrl_c().await;
}

#[cfg(unix)]
async fn signal() {
    use tokio::signal::unix::{SignalKind, signal};
    let (Ok(mut term), Ok(mut int)) = (signal(SignalKind::terminate()), signal(SignalKind::interrupt())) else {
        return std::future::pending().await;
    };
    tokio::select! { _ = term.recv() => {}, _ = int.recv() => {} }
}

/// A proxy that runs inside another program (the desktop app). Stop it with [`Handle::shutdown`].
/// It installs no signal handlers: the host program owns signals.
pub struct Handle {
    _lease: Option<std::fs::File>,
    port: u16,
    enter: Option<Arc<enter::Enter>>,
    native: native::NativeHub,
    stop_server: Option<tokio::sync::oneshot::Sender<()>>,
    server: tokio::task::JoinHandle<anyhow::Result<()>>,
    /// Holds the sidecar: it stops it on request and reports when it dies by itself.
    watcher: Option<(tokio::sync::oneshot::Sender<()>, tokio::task::JoinHandle<()>)>,
    sidecar_died: tokio::sync::watch::Receiver<Option<String>>,
    sidecar_pid: Option<u32>,
    /// The helper socket of computer control. Dropping it removes the socket file.
    #[cfg(unix)]
    computer_socket: Option<computer::ComputerSocket>,
    computer: computer::ComputerHub,
}

impl Handle {
    /// The loopback port the proxy listens on.
    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    /// The bridge to the native key helper. The desktop app attaches the helper stream to it.
    pub fn native_hub(&self) -> native::NativeHub {
        self.native.clone()
    }

    /// The computer control hub (ADR-037). The socket, the web channel and the REST routes share it.
    pub fn computer_hub(&self) -> computer::ComputerHub {
        self.computer.clone()
    }

    /// The path of the computer socket, when a sidecar runs. The token is not exposed here.
    pub fn computer_socket_path(&self) -> Option<&std::path::Path> {
        #[cfg(unix)]
        { self.computer_socket.as_ref().map(computer::ComputerSocket::path) }
        #[cfg(not(unix))]
        { None }
    }

    pub fn sidecar_pid(&self) -> Option<u32> {
        self.sidecar_pid
    }

    /// A one-time URL that signs the window in. `None` unless the config has a bootstrap token.
    pub fn enter_url(&self) -> anyhow::Result<Option<String>> {
        let Some(enter) = &self.enter else { return Ok(None) };
        Ok(Some(format!("{}{}?n={}", self.url(), enter::ENTER_PATH, enter.mint()?)))
    }

    /// A future that resolves with a message when the sidecar exits by itself (never, with no spawned sidecar).
    /// It owns its data, so the app can wait on it while it keeps the handle.
    pub fn sidecar_exit(&self) -> impl Future<Output = String> + Send + 'static {
        let mut rx = self.sidecar_died.clone();
        async move {
            loop {
                if let Some(msg) = rx.borrow_and_update().clone() {
                    return msg;
                }
                if rx.changed().await.is_err() {
                    return std::future::pending().await;
                }
            }
        }
    }

    /// Stop the proxy, then the sidecar and its process group. Returns when both are gone.
    pub async fn shutdown(mut self) {
        if let Some(tx) = self.stop_server.take() {
            let _ = tx.send(());
        }
        let _ = tokio::time::timeout(SHUTDOWN_GRACE, &mut self.server).await;
        if let Some((stop, task)) = self.watcher.take() {
            let _ = stop.send(());
            let _ = task.await;
        }
    }
}

/// Start the proxy (and the sidecar, in spawn mode) without blocking. `config.listen` may use port 0.
pub async fn run_embedded(config: Config) -> anyhow::Result<Handle> {
    start_host(config, cfg!(unix)).await
}

pub async fn run_web(config: Config) -> anyhow::Result<Handle> {
    start_host(config, false).await
}

async fn start_engine(
    spawn: &sidecar::SpawnConfig, _hub: &computer::ComputerHub, _native: bool,
) -> anyhow::Result<(Sidecar, Option<computer::ComputerSocket>)> {
    #[cfg(unix)]
    if _native {
        let socket = computer::socket::start(_hub.clone(), &spawn.data_dir)?;
        let sidecar = Sidecar::spawn_with_computer(spawn, Some(&socket.bootstrap())).await?;
        return Ok((sidecar, Some(socket)));
    }
    Ok((Sidecar::spawn(spawn).await?, None))
}

async fn start_host(config: Config, native: bool) -> anyhow::Result<Handle> {
    anyhow::ensure!(config.listen.ip().is_loopback(), "loopback required");
    let _lease = engine_lease(&config)?;
    let listener = TcpListener::bind(config.listen).await.with_context(|| format!("bind {}", config.listen))?;
    let port = listener.local_addr()?.port();
    let hub = computer::ComputerHub::new();
    let (upstream, sidecar, enter, computer_socket): (Upstream, Option<Sidecar>, Option<Arc<enter::Enter>>, Option<computer::ComputerSocket>) = match &config.sidecar {
        SidecarMode::Url(url) => (Upstream::parse_loopback(url)?, None, None, None),
        SidecarMode::Spawn(spawn) => {
            let (s, socket) = start_engine(spawn, &hub, native).await?;
            let enter = spawn.bootstrap_token.clone().map(|t| Arc::new(enter::Enter::new(t)));
            (s.upstream.clone(), Some(s), enter, socket)
        }
    };
    #[cfg(not(unix))]
    let _ = computer_socket;
    let sidecar_pid = sidecar.as_ref().map(Sidecar::pid);
    let api = match &config.sidecar {
        SidecarMode::Spawn(spawn) if !native => api::ApiState::open(&spawn.data_dir),
        _ => api_state(&config),
    };
    let mut state = ProxyState::new(upstream, Vec::new()).with_api(api).with_computer(hub.clone()).with_usage();
    if let Some(e) = &enter {
        state = state.with_enter(e.clone());
    }
    if let SidecarMode::Spawn(spawn) = &config.sidecar
        && native && cfg!(target_os = "macos") && enter.is_some()
    {
        state.phone = Some(phone::Phone::new(spawn.data_dir.clone(), port, state.clone()));
    }
    let native = state.native.clone();
    tracing::info!(port, "orbit-proxy embedded ready");
    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(serve(listener, state, async {
        let _ = stop_rx.await;
    }));
    let (died_tx, died_rx) = tokio::sync::watch::channel(None);
    let watcher = sidecar.map(|mut s| {
        let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            tokio::select! {
                _ = stopped => {}
                status = s.exited() => {
                    let _ = died_tx.send(Some(format!("the sidecar exited: {status:?}")));
                }
            }
            s.stop().await; // after a crash this only clears the process group
        });
        (stop, task)
    });
    Ok(Handle { _lease, port, enter, native, stop_server: Some(stop_tx), server, watcher, sidecar_died: died_rx, sidecar_pid, #[cfg(unix)] computer_socket, computer: hub })
}
