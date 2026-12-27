//! Optional user-session engine. The normal embedded launcher remains the default.
//! The attachment endpoint lives in a private profile and has no network listener.
use crate::launch;
use anyhow::{Context, ensure};
use std::{
    os::unix::fs::{MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    time::timeout,
};

const VERSION: &[u8; 8] = b"ORBIT001";
const LIMIT: Duration = Duration::from_secs(3);

pub fn attached() -> bool {
    std::env::args_os().any(|arg| arg == "--workspace")
}

fn endpoint(data: &Path) -> anyhow::Result<(PathBuf, u32)> {
    let info = std::fs::symlink_metadata(data)?;
    ensure!(
        info.is_dir() && info.mode() & 0o077 == 0,
        "Separate engine mode requires a private Orbit data folder"
    );
    Ok((data.join("workspace.sock"), info.uid()))
}

async fn attach(stream: &mut UnixStream, owner: u32, stack: &launch::Stack) -> anyhow::Result<()> {
    ensure!(
        stream.peer_cred()?.uid() == owner,
        "Different profile owner"
    );
    let mut version = [0u8; 8];
    stream.read_exact(&mut version).await?;
    ensure!(&version == VERSION, "Incompatible interface");
    let url = stack.enter_url()?;
    stream.write_all(VERSION).await?;
    stream.write_u16(stack.proxy.port()).await?;
    stream.write_u16(url.len().try_into()?).await?;
    stream.write_all(url.as_bytes()).await?;
    stream.shutdown().await?;
    Ok(())
}

pub async fn connect(data: &Path) -> anyhow::Result<(String, u16)> {
    let (path, owner) = endpoint(data)?;
    timeout(LIMIT, async {
        let mut stream = UnixStream::connect(path)
            .await
            .context("Start Orbit with --engine first")?;
        ensure!(stream.peer_cred()?.uid() == owner, "Different engine owner");
        stream.write_all(VERSION).await?;
        let mut version = [0u8; 8];
        stream
            .read_exact(&mut version)
            .await
            .context("Engine handshake failed. Check interface compatibility.")?;
        ensure!(&version == VERSION, "Incompatible Orbit Engine");
        let port = stream.read_u16().await?;
        let len = stream.read_u16().await?;
        ensure!(len <= 512, "Unexpected attachment response");
        let mut entry = vec![0; usize::from(len)];
        stream.read_exact(&mut entry).await?;
        let url = String::from_utf8(entry).context("Invalid entry address")?;
        ensure!(
            url.starts_with(&format!("http://127.0.0.1:{port}/__orbit/enter?n=")),
            "Unexpected engine origin"
        );
        Ok((url, port))
    })
    .await
    .context("Engine did not respond")?
}

/// The foreground supervisor owns only its child and a private lifetime
/// socket. The child alone holds the profile lease and starts the sidecar.
pub async fn supervise() -> anyhow::Result<()> {
    use std::os::{fd::OwnedFd, unix::net::UnixStream as StdStream};
    let quit = crate::shutdown_signal();
    tokio::pin!(quit);
    let mut budget = RecoveryBudget::default();
    loop {
        let (guard, child_socket) = StdStream::pair()?;
        let mut child = tokio::process::Command::new(std::env::current_exe()?)
            .arg("--engine-runtime")
            .stdin(std::process::Stdio::from(OwnedFd::from(child_socket)))
            .spawn()?;
        tracing::info!(pid=?child.id(), "Started supervised engine");
        let status = tokio::select! {
            status = child.wait() => status?,
            () = &mut quit => {
                drop(guard);
                child.wait().await?;
                return Ok(());
            }
        };
        if status.success() {
            return Ok(());
        }
        // A startup refusal (including a busy profile) or an exhausted
        // sidecar budget must propagate instead of starting another loop.
        ensure!(
            status.code().is_none() || status.code() == Some(101),
            "Engine stopped with {status}"
        );
        let delay = budget
            .next_delay()
            .context("Engine recovery limit reached")?
            + Duration::from_secs(3);
        tracing::warn!(%status, ?delay, "Recovering engine process");
        tokio::select! {
            () = &mut quit => return Ok(()),
            () = tokio::time::sleep(delay) => {}
        }
    }
}

async fn stop_requested() {
    // EOF also handles an unexpectedly closed supervisor. Duplicate the
    // descriptor so Tokio only owns its own copy.
    use std::os::{fd::AsFd, unix::net::UnixStream as StdStream};
    let Ok(fd) = std::io::stdin().as_fd().try_clone_to_owned() else {
        return;
    };
    let guard = StdStream::from(fd);
    if guard.set_nonblocking(true).is_err() {
        return;
    }
    let Ok(mut guard) = UnixStream::from_std(guard) else {
        return;
    };
    tokio::select! {
        () = crate::shutdown_signal() => {},
        _ = guard.read_u8() => {}
    }
}

/// A normal stop and an initial launch failure are never restart requests.
pub async fn run(data: &Path) -> anyhow::Result<()> {
    let mut budget = RecoveryBudget::default();
    let quit = stop_requested();
    tokio::pin!(quit);
    loop {
        let Some(reason) = serve(data, &mut quit).await? else {
            return Ok(());
        };
        let delay = budget.next_delay().context(reason.clone())?;
        tracing::warn!(%reason, ?delay, "Sidecar exited unexpectedly. Recovering Orbit Engine");
        tokio::select! {
            () = &mut quit => return Ok(()),
            () = tokio::time::sleep(delay) => {}
        }
    }
}

#[derive(Default)]
pub struct RecoveryBudget {
    failures: std::collections::VecDeque<std::time::Instant>,
}

impl RecoveryBudget {
    pub fn next_delay(&mut self) -> Option<Duration> {
        self.failures
            .retain(|at| at.elapsed() < Duration::from_secs(120));
        if self.failures.len() >= 3 {
            return None;
        }
        let delay = Duration::from_secs(1 << self.failures.len());
        self.failures.push_back(std::time::Instant::now());
        Some(delay)
    }
}

async fn serve(
    data: &Path,
    mut quit: impl Future<Output = ()> + Unpin,
) -> anyhow::Result<Option<String>> {
    let (path, owner) = endpoint(data)?;
    let stack = launch::start_engine(data).await?;
    // Only the holder of the profile lease can replace a stale listener.
    let outcome = async {
        use std::os::unix::fs::FileTypeExt;
        if let Ok(metadata) = std::fs::symlink_metadata(&path) {
            ensure!(
                metadata.file_type().is_socket() && metadata.uid() == owner,
                "Unexpected workspace endpoint"
            );
            std::fs::remove_file(&path)?;
        }
        let listener = UnixListener::bind(&path)?;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
        tracing::info!("Orbit Engine ready. Open the interface with --workspace.");
        let died = stack.proxy.sidecar_exit();
        tokio::pin!(died);
        let result = loop {
            tokio::select! {
                ()=&mut quit=>break Ok(None),
                detail=&mut died=>break Ok(Some(detail)),
                incoming=listener.accept()=>{
                    let (mut stream,_)=incoming?;
                    if !matches!(timeout(LIMIT,attach(&mut stream,owner,&stack)).await,Ok(Ok(()))) {
                        tracing::warn!("Declined workspace attachment");
                    }
                }
            }
        };
        drop(listener);
        let _ = std::fs::remove_file(&path);
        result
    }
    .await;
    stack.shutdown().await;
    outcome
}
