//! ADR-060: one warm driver child for the whole app run.
//!
//! The pool starts `cua-driver mcp --direct` the first time it is needed, keeps it between calls and between sessions, and stops it
//! after 120 s with no call. Halt kills it at once. A dead child is started again by the next call. A call that died is never
//! sent again: the error goes to the caller, and only a new call (from a new proposal) uses the new child.
//!
//! Kept from ADR-052 and ADR-053: `mcp --direct`, the scrubbed environment, the pinned file, the telemetry check (now once for
//! each driver file and home), the 30 s call limit and the kill on cancel, timeout, crash or a line over 1 MiB.
//! `epoch` counts each start and each stop. A driver that sees a new epoch treats every older snapshot as stale.
use crate::cua_args::ToolCall;
use crate::cua_live::{CALL_TIMEOUT, LiveClient, LiveError, Reply};
use crate::driver::{Cancel, DriverError};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// Stop the child after this long with no call (10 minutes keeps repeated CUA turns hot).
pub const IDLE_STOP: Duration = Duration::from_secs(600);
const MIN_POLL: Duration = Duration::from_millis(20);
const MAX_POLL: Duration = Duration::from_secs(5);

struct Inner {
    bin: PathBuf,
    home: PathBuf,
    call_timeout: Duration,
    idle: Duration,
    client: Option<LiveClient>,
    last_used: Instant,
    epoch: u64,
}

/// Cheap to clone. The last clone to drop kills the child.
#[derive(Clone)]
pub struct WarmPool(Arc<Mutex<Inner>>);

impl WarmPool {
    pub fn new(bin: &Path, home: &Path) -> Self {
        Self::with_timings(bin, home, IDLE_STOP, CALL_TIMEOUT)
    }

    pub fn with_timings(bin: &Path, home: &Path, idle: Duration, call_timeout: Duration) -> Self {
        let inner = Arc::new(Mutex::new(Inner {
            bin: bin.to_owned(),
            home: home.to_owned(),
            call_timeout,
            idle,
            client: None,
            last_used: Instant::now(),
            epoch: 0,
        }));
        let (weak, poll) = (Arc::downgrade(&inner), (idle / 4).clamp(MIN_POLL, MAX_POLL));
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(poll);
                let Some(inner) = weak.upgrade() else { return };
                let mut g = inner.lock().unwrap_or_else(|e| e.into_inner());
                if g.client.is_some() && g.last_used.elapsed() >= g.idle {
                    g.stop();
                }
            }
        });
        Self(inner)
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Start the child if none runs (or the old one died). A start that fails is an explicit error and starts nothing.
    pub fn ensure_started(&self) -> Result<(), LiveError> {
        self.lock().ensure()
    }

    /// One tool call on the warm child. A set `cancel` kills the child and sends nothing. After an `Err` the child is gone
    /// and the outcome of the call is unknown: it is never sent again.
    pub fn call(&self, call: &ToolCall, cancel: &Cancel) -> Result<Reply, DriverError> {
        self.call_pinned(call, cancel, None)
    }

    /// Like `call`, but with `Some(epoch)` the call goes out only to the very child that the caller's snapshot came from. If the
    /// child was stopped or restarted since (idle stop, Halt, crash), nothing is sent and the call is a `Crash`. This keeps the
    /// element tokens of an old child from reaching a new one.
    pub fn call_pinned(&self, call: &ToolCall, cancel: &Cancel, epoch: Option<u64>) -> Result<Reply, DriverError> {
        let mut g = self.lock();
        if cancel.is_set() {
            g.stop();
            return Err(DriverError::Cancelled);
        }
        if let Some(want) = epoch
            && (g.epoch != want || !g.client.as_ref().is_some_and(LiveClient::is_alive))
        {
            return Err(DriverError::Crash);
        }
        g.ensure().map_err(|_| DriverError::Crash)?;
        let reply = g.client.as_mut().ok_or(DriverError::Crash)?.call(call, cancel);
        match reply {
            Ok(r) => {
                g.last_used = Instant::now();
                Ok(r)
            }
            Err(e) => {
                g.stop();
                Err(e)
            }
        }
    }

    /// Kill the child now (Halt). The next call starts a new one.
    pub fn kill(&self) {
        self.lock().stop();
    }

    pub fn epoch(&self) -> u64 {
        self.lock().epoch
    }

    pub fn is_running(&self) -> bool {
        self.lock().client.as_ref().is_some_and(LiveClient::is_alive)
    }
}

impl Inner {
    fn ensure(&mut self) -> Result<(), LiveError> {
        if self.client.as_ref().is_some_and(LiveClient::is_alive) {
            return Ok(());
        }
        self.stop();
        let client = LiveClient::start_cached(&self.bin, &self.home, self.call_timeout)?;
        self.client = Some(client);
        self.last_used = Instant::now();
        self.epoch += 1;
        Ok(())
    }

    fn stop(&mut self) {
        if let Some(mut c) = self.client.take() {
            c.kill();
            self.epoch += 1;
        }
    }
}
