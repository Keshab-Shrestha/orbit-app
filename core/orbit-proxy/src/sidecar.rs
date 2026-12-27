//! Start, wait for, and stop the Node sidecar. It runs in its own process group,
//! so stopping it also stops anything it started.
use crate::upstream::Upstream;
#[cfg(unix)]
use std::sync::{Arc, Mutex};
#[cfg(unix)]
use tokio::task::JoinHandle;
use anyhow::{Context, bail};
use std::{
    path::PathBuf,
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    process::{Child, Command},
    time::{Instant, sleep, timeout},
};

const READY_TIMEOUT: Duration = Duration::from_secs(90);
#[cfg(unix)]
const TERM_GRACE: Duration = Duration::from_secs(8);
/// Exit code returned by the Node sidecar (`@orbit/contracts` `SERVER_EXIT_CODE_STATE_DIR_OWNED`)
/// when `server-owner.sqlite` is locked by another server.
const OWNERSHIP_BUSY_EXIT: i32 = 78;
/// During a fast desktop relaunch, the outgoing sidecar can take a moment to finish Effect teardown
/// and release `server-owner.sqlite`. Retry transiently before reporting another server is running.
const OWNERSHIP_RETRY_BUDGET: Duration = Duration::from_secs(10);
const OWNERSHIP_RETRY_DELAY: Duration = Duration::from_millis(500);

enum WaitError {
    OwnershipBusy(std::process::ExitStatus),
    Other(anyhow::Error),
}

#[derive(Clone, Debug)]
pub struct SpawnConfig {
    pub node: String,
    /// Folder that holds the entry file (the renamed server).
    pub sidecar_dir: PathBuf,
    /// Entry file, relative to `sidecar_dir`: `src/bin.ts` from source, `dist/bin.mjs` in the app.
    pub entry: PathBuf,
    /// Desktop launch credential. When set, the sidecar starts in desktop mode and reads it (with the port and the data dir)
    /// from one JSON line on its stdin. It never goes in argv, in env or in a log. The sidecar accepts it as a pairing credential.
    pub bootstrap_token: Option<String>,
    /// Becomes `ORBIT_HOME` of the sidecar.
    pub data_dir: PathBuf,
    /// Sidecar stdout and stderr go here. The file holds no credential (they go over stdin), but it may hold user data, so keep it private.
    pub log_path: PathBuf,
}

/// How the sidecar reaches the computer hub (ADR-040). Both fields travel on the stdin bootstrap line, never in env or argv.
#[derive(Clone)]
pub struct ComputerBootstrap {
    pub socket_path: String,
    pub token: String,
}

impl std::fmt::Debug for ComputerBootstrap {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ComputerBootstrap").field("socket_path", &self.socket_path).field("token", &"<redacted>").finish()
    }
}

pub struct Sidecar {
    #[cfg(windows)]
    job: Option<std::os::windows::io::OwnedHandle>,
    child: Child,
    pid: u32,
    pub upstream: Upstream,
    /// The processes that the sidecar started (ACP agents, a local provider server). A helper may run in its own process group,
    /// so the group signal does not reach it. A background task keeps this list fresh while the sidecar runs, and `stop` sweeps it.
    #[cfg(unix)]
    tracked: Arc<Mutex<Vec<Tracked>>>,
    #[cfg(unix)]
    tracker: Option<JoinHandle<()>>,
}

/// A process that started below the sidecar. The command text guards against a reused pid.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tracked {
    pub pid: u32,
    pub command: String,
}

#[cfg(unix)]
const TRACK_INTERVAL: Duration = Duration::from_secs(2);
#[cfg(unix)]
const SWEEP_GRACE: Duration = Duration::from_secs(2);

/// Lines of `ps -axo pid=,ppid=,command=`: pid, parent pid, command text. A bad line is skipped.
pub fn parse_ps(output: &str) -> Vec<(u32, u32, String)> {
    output
        .lines()
        .filter_map(|line| {
            let mut parts = line.split_whitespace();
            let pid = parts.next()?.parse().ok()?;
            let ppid = parts.next()?.parse().ok()?;
            let command = parts.collect::<Vec<_>>().join(" ");
            (!command.is_empty()).then_some((pid, ppid, command))
        })
        .collect()
}

/// Every process below `root`, found through the parent links. `root` itself is not in the result.
pub fn descendants_of(root: u32, table: &[(u32, u32, String)]) -> Vec<Tracked> {
    let mut found: Vec<Tracked> = Vec::new();
    let mut frontier = vec![root];
    while let Some(parent) = frontier.pop() {
        for (pid, ppid, command) in table {
            if *ppid == parent && *pid != root && !found.iter().any(|t| t.pid == *pid) {
                found.push(Tracked { pid: *pid, command: command.clone() });
                frontier.push(*pid);
            }
        }
    }
    found
}

#[cfg(unix)]
async fn ps_table() -> Vec<(u32, u32, String)> {
    let out = Command::new("ps").args(["-axo", "pid=,ppid=,command="]).stderr(Stdio::null()).output().await;
    out.map(|o| parse_ps(&String::from_utf8_lossy(&o.stdout))).unwrap_or_default()
}

/// Add new descendants and drop the ones that are gone or whose pid now runs another command.
#[cfg(unix)]
fn merge_tracked(list: &mut Vec<Tracked>, fresh: Vec<Tracked>, table: &[(u32, u32, String)]) {
    list.retain(|t| table.iter().any(|(pid, _, command)| *pid == t.pid && *command == t.command));
    for item in fresh {
        if !list.iter().any(|t| t.pid == item.pid) {
            list.push(item);
        }
    }
}

/// TERM, then KILL, each process that still runs with the command it had. Returns how many it had to signal.
#[cfg(unix)]
pub async fn sweep(tracked: &[Tracked]) -> usize {
    let me = std::process::id();
    let table = ps_table().await;
    let alive: Vec<&Tracked> = tracked
        .iter()
        .filter(|t| t.pid > 1 && t.pid != me && table.iter().any(|(pid, _, command)| *pid == t.pid && *command == t.command))
        .collect();
    for t in &alive {
        signal_pid(t.pid, "TERM").await;
    }
    if alive.is_empty() {
        return 0;
    }
    sleep(SWEEP_GRACE).await;
    let table = ps_table().await;
    for t in &alive {
        if table.iter().any(|(pid, _, command)| *pid == t.pid && *command == t.command) {
            signal_pid(t.pid, "KILL").await;
        }
    }
    alive.len()
}

#[cfg(unix)]
async fn signal_pid(pid: u32, sig: &str) {
    let _ = Command::new("kill").args(["-s", sig, &pid.to_string()]).stderr(Stdio::null()).status().await;
}

impl Sidecar {
    pub async fn spawn(cfg: &SpawnConfig) -> anyhow::Result<Self> {
        Self::spawn_with_computer(cfg, None).await
    }

    /// `computer` goes to the sidecar on the stdin bootstrap line (ADR-040). It needs `cfg.bootstrap_token`: without that
    /// line the sidecar has no bootstrap channel, so it gets no computer access. Its values are never logged.
    pub async fn spawn_with_computer(cfg: &SpawnConfig, computer: Option<&ComputerBootstrap>) -> anyhow::Result<Self> {
        let retry_deadline = Instant::now() + OWNERSHIP_RETRY_BUDGET;
        loop {
            match Self::spawn_once(cfg, computer).await {
                Ok(sidecar) => return Ok(sidecar),
                Err(WaitError::OwnershipBusy(status))
                    if cfg.bootstrap_token.is_some() && Instant::now() + OWNERSHIP_RETRY_DELAY < retry_deadline =>
                {
                    tracing::warn!(%status, data = %cfg.data_dir.display(), "sidecar ownership lock busy, retrying");
                    sleep(OWNERSHIP_RETRY_DELAY).await;
                }
                Err(WaitError::OwnershipBusy(status)) => {
                    bail!(
                        "another Orbit server is already running for {} ({status}; see {})",
                        cfg.data_dir.display(),
                        cfg.log_path.display()
                    );
                }
                Err(WaitError::Other(err)) => return Err(err),
            }
        }
    }

    async fn spawn_once(cfg: &SpawnConfig, computer: Option<&ComputerBootstrap>) -> Result<Self, WaitError> {
        if !cfg.sidecar_dir.join(&cfg.entry).is_file() {
            return Err(WaitError::Other(anyhow::anyhow!(
                "no {} in sidecar dir {} (use --sidecar-dir)",
                cfg.entry.display(),
                cfg.sidecar_dir.display()
            )));
        }
        std::fs::create_dir_all(&cfg.data_dir)
            .with_context(|| format!("create {}", cfg.data_dir.display()))
            .map_err(WaitError::Other)?;
        let port = free_loopback_port().await.map_err(WaitError::Other)?;
        let log = orbit_store::private_fs::file()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&cfg.log_path)
            .with_context(|| format!("create {}", cfg.log_path.display()))
            .map_err(WaitError::Other)?;
        let mut cmd = Command::new(&cfg.node);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        cmd.arg(&cfg.entry)
            .current_dir(&cfg.sidecar_dir)
            .env("ORBIT_HOME", &cfg.data_dir)
            .env("ORBIT_PORT", port.to_string())
            .env("ORBIT_HOST", "127.0.0.1")
            .env("ORBIT_NO_BROWSER", "1")
            .stdout(log.try_clone().map_err(|e| WaitError::Other(e.into()))?)
            .stderr(log)
            .kill_on_drop(true);
        #[cfg(unix)]
        cmd.process_group(0);
        if cfg.bootstrap_token.is_some() {
            #[cfg(target_os = "macos")]
            cmd.env("ORBIT_TAURI_PID", std::process::id().to_string());
            cmd.env("ORBIT_MODE", "desktop").env("ORBIT_ENGINE_PARENT", std::process::id().to_string()).env("ORBIT_BOOTSTRAP_FD", "0").stdin(Stdio::piped());
        } else {
            cmd.env("ORBIT_MODE", "web").stdin(Stdio::null());
        }
        let mut child = cmd.spawn().with_context(|| format!("start {}", cfg.node)).map_err(WaitError::Other)?;
        #[cfg(windows)]
        let job = crate::windows_job::attach(&child).context("isolate sidecar process tree").map_err(WaitError::Other)?;
        let pid = child.id().context("sidecar exited at once").map_err(WaitError::Other)?;
        if let Some(token) = &cfg.bootstrap_token {
            let mut envelope = serde_json::json!({
                "mode": "desktop", "noBrowser": true, "port": port, "orbitHome": cfg.data_dir, "host": "127.0.0.1",
                "desktopBootstrapToken": token, "tailscaleServeEnabled": false, "tailscaleServePort": 443,
            });
            if let Some(c) = computer {
                envelope["computerSocketPath"] = c.socket_path.clone().into();
                envelope["computerToken"] = c.token.clone().into();
            }
            let mut stdin = child.stdin.take().context("sidecar stdin missing").map_err(WaitError::Other)?;
            let line = format!("{envelope}\n");
            if let Err(err) = stdin.write_all(line.as_bytes()).await {
                #[cfg(unix)]
                signal_group(pid, "KILL").await;
                return Err(WaitError::Other(anyhow::Error::new(err).context("write the bootstrap line to the sidecar")));
            }
            drop(stdin); // EOF: the sidecar reads one line
        }
        #[cfg(unix)]
        let tracked = Arc::new(Mutex::new(Vec::new()));
        #[cfg(unix)]
        let tracker = Some(tokio::spawn(track_descendants(pid, tracked.clone())));
        let mut sidecar = Self {
            child, pid, upstream: Upstream::local(port),
            #[cfg(unix)]
            tracked,
            #[cfg(unix)]
            tracker,
            #[cfg(windows)]
            job: Some(job),
        };
        tracing::info!(pid, port, log = %cfg.log_path.display(), "sidecar started");
        if let Err(err) = sidecar.wait_ready().await {
            sidecar.stop().await;
            return Err(err);
        }
        Ok(sidecar)
    }

    async fn wait_ready(&mut self) -> Result<(), WaitError> {
        let deadline = Instant::now() + READY_TIMEOUT;
        while Instant::now() < deadline {
            if let Some(status) = self.child.try_wait().map_err(|e| WaitError::Other(e.into()))? {
                if status.code() == Some(OWNERSHIP_BUSY_EXIT) {
                    return Err(WaitError::OwnershipBusy(status));
                }
                return Err(WaitError::Other(anyhow::anyhow!("sidecar exited during start: {status} (see its log)")));
            }
            if descriptor_ok(self.upstream.authority()).await {
                tracing::info!("sidecar ready");
                return Ok(());
            }
            sleep(Duration::from_millis(250)).await;
        }
        Err(WaitError::Other(anyhow::anyhow!("sidecar not ready after {}s", READY_TIMEOUT.as_secs())))
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// Resolves when the sidecar process exits.
    pub async fn exited(&mut self) -> std::io::Result<std::process::ExitStatus> {
        self.child.wait().await
    }

    #[cfg(windows)]
    pub async fn stop(&mut self) {
        drop(self.job.take());
        let _ = self.child.wait().await;
    }

    /// SIGTERM the group, wait, then SIGKILL whatever is left. Then sweep the helpers that the sidecar started in their own
    /// process groups (ACP agents, a local provider server): the group signal does not reach them. No orphans.
    #[cfg(unix)]
    pub async fn stop(&mut self) {
        if let Some(tracker) = self.tracker.take() {
            tracker.abort();
        }
        // A last look while the sidecar still lives, then the list of the earlier looks.
        let table = ps_table().await;
        let mut list = self.tracked.lock().unwrap_or_else(|e| e.into_inner()).clone();
        merge_tracked(&mut list, descendants_of(self.pid, &table), &table);
        signal_group(self.pid, "TERM").await;
        if timeout(TERM_GRACE, self.child.wait()).await.is_err() {
            tracing::warn!("sidecar ignored SIGTERM, killing");
            let _ = self.child.kill().await;
        }
        signal_group(self.pid, "KILL").await; // children of the sidecar, if any
        let swept = sweep(&list).await;
        if swept > 0 {
            tracing::warn!(swept, "the sidecar left helper processes: stopped them");
        }
        tracing::info!("sidecar stopped");
    }
}

/// Every `TRACK_INTERVAL`, remember the processes below the sidecar. After a crash the parent links are gone,
/// so `stop` needs this list from before.
#[cfg(unix)]
async fn track_descendants(root: u32, tracked: Arc<Mutex<Vec<Tracked>>>) {
    loop {
        sleep(TRACK_INTERVAL).await;
        let table = ps_table().await;
        let fresh = descendants_of(root, &table);
        let mut list = tracked.lock().unwrap_or_else(|e| e.into_inner());
        merge_tracked(&mut list, fresh, &table);
    }
}

// ponytail (also used by the desktop key helper supervisor): shells out to kill(1) to signal a process group without unsafe or a libc crate.
#[cfg(unix)]
pub async fn signal_group(pid: u32, sig: &str) {
    let _ = Command::new("kill").args(["-s", sig, "--", &format!("-{pid}")]).stderr(Stdio::null()).status().await;
}

async fn free_loopback_port() -> anyhow::Result<u16> {
    let l = TcpListener::bind("127.0.0.1:0").await?;
    Ok(l.local_addr()?.port()) // closed again on return; a small race is accepted
}

/// True when `GET /.well-known/orbit/environment` answers 200.
async fn descriptor_ok(authority: &str) -> bool {
    let probe = async {
        let mut s = TcpStream::connect(authority).await?;
        let req = format!("GET /.well-known/orbit/environment HTTP/1.1\r\nHost: {authority}\r\nConnection: close\r\n\r\n");
        s.write_all(req.as_bytes()).await?;
        let mut head = [0u8; 12];
        s.read_exact(&mut head).await?;
        Ok::<_, std::io::Error>(head.starts_with(b"HTTP/1.1 200"))
    };
    matches!(timeout(Duration::from_secs(2), probe).await, Ok(Ok(true)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table() -> Vec<(u32, u32, String)> {
        parse_ps("  10     1 /app/orbit\n  20    10 node dist/bin.mjs\n  30    20 gemini --acp\n  31    30 node child\n  40     1 other tool\nbad line\n  50    20\n")
    }

    #[test]
    fn ps_lines_become_rows_and_bad_lines_are_skipped() {
        let rows = table();
        assert_eq!(rows.len(), 5, "the bad line and the line with no command are gone");
        assert_eq!(rows[2], (30, 20, "gemini --acp".to_owned()));
    }

    #[test]
    fn descendants_follow_the_parent_links_at_any_depth() {
        let found = descendants_of(20, &table());
        let pids: Vec<u32> = found.iter().map(|t| t.pid).collect();
        assert_eq!(pids.len(), 2);
        assert!(pids.contains(&30) && pids.contains(&31), "child and grandchild");
        assert!(!pids.contains(&20) && !pids.contains(&40), "not the root, not an unrelated process");
    }

    #[test]
    fn merge_drops_gone_processes_and_reused_pids_and_keeps_new_ones() {
        let rows = table();
        let mut list = vec![
            Tracked { pid: 30, command: "gemini --acp".into() },
            Tracked { pid: 99, command: "gone".into() },
            Tracked { pid: 31, command: "a different command now".into() },
        ];
        merge_tracked(&mut list, descendants_of(20, &rows), &rows);
        let mut pids: Vec<u32> = list.iter().map(|t| t.pid).collect();
        pids.sort_unstable();
        assert_eq!(pids, vec![30, 31], "99 is gone; 31 comes back with its real command");
        assert_eq!(list.iter().find(|t| t.pid == 31).map(|t| t.command.as_str()), Some("node child"));
    }

    fn alive(pid: u32) -> bool {
        std::process::Command::new("kill").args(["-0", &pid.to_string()]).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false)
    }

    /// A helper that outlives its killed parent: the sweep stops it. A process with another command at a tracked pid is left alone.
    #[tokio::test]
    async fn sweep_stops_an_orphaned_helper_and_spares_a_reused_pid() {
        let mut parent = Command::new("sh").args(["-c", "sleep 4399 & wait"]).stdout(Stdio::null()).stderr(Stdio::null()).spawn().expect("parent");
        let parent_pid = parent.id().expect("pid");
        let mut found = Vec::new();
        for _ in 0..40 {
            found = descendants_of(parent_pid, &ps_table().await);
            if found.iter().any(|t| t.command == "sleep 4399") {
                break;
            }
            sleep(Duration::from_millis(50)).await;
        }
        let helper = found.iter().find(|t| t.command == "sleep 4399").expect("the helper is tracked").clone();
        parent.kill().await.expect("kill the parent");
        assert!(alive(helper.pid), "the helper outlives its parent");

        let bystander = Tracked { pid: helper.pid, command: "not the helper command".into() };
        assert_eq!(sweep(&[bystander]).await, 0, "a pid with another command is not touched");
        assert!(alive(helper.pid));

        assert_eq!(sweep(std::slice::from_ref(&helper)).await, 1);
        for _ in 0..40 {
            if !alive(helper.pid) {
                break;
            }
            sleep(Duration::from_millis(50)).await;
        }
        assert!(!alive(helper.pid), "the helper is gone after the sweep");
    }
}
