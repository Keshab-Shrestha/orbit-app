//! The observer runs beside the relay, never in it.
//!
//! Hot path (in `ws.rs`): [`ConnObserver::offer`] checks the length of a frame, clones a reference counted handle to the
//! text and calls `try_send` on a bounded channel. It never waits, never copies the frame, never fails the relay.
//! When the channel is full, or the frame is too big, the frame is not observed and `droppedFrames` goes up by one.
//!
//! Off the hot path: one task for each connection joins parts and extracts facts. One writer task takes facts from a
//! bounded channel (again `try_send`: a full channel drops the fact and counts it) and stores them in batches through
//! `spawn_blocking`. A stalled store therefore fills two channels and then drops. The relay does not notice.
//!
//! What it logs: a code and a counter. A frame, a field and a count never appear in a log line.
use super::extract::{Extractor, MAX_FRAME};
use orbit_store::{Recorded, Store, USAGE_RETENTION_DAYS, UsageFact, time::{iso, now_ms}};
use serde::Serialize;
use std::{
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Utf8Bytes;

/// Frames waiting for the extractor of one connection.
const FRAME_QUEUE: usize = 256;
/// Facts waiting for the writer.
const FACT_QUEUE: usize = 1024;
/// Facts in one store transaction.
const BATCH: usize = 128;
const PRUNE_EVERY: Duration = Duration::from_secs(24 * 60 * 60);

/// Where facts go. The store in production. A test passes its own to stall or to watch the writer.
pub type Sink = Arc<dyn Fn(Vec<UsageFact>) -> orbit_store::Result<Recorded> + Send + Sync>;
/// Runs once a day on a blocking thread.
pub type Prune = Arc<dyn Fn() + Send + Sync>;

#[derive(Default)]
struct Stats {
    dropped_frames: AtomicU64,
    parse_failures: AtomicU64,
    write_failures: AtomicU64,
}

struct Inner {
    stats: Stats,
    since: i64,
    facts: mpsc::Sender<UsageFact>,
}

/// The state of the observer, as `GET /usage/status` shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageStatus {
    pub observing: bool,
    /// Frames or facts that were not observed because a queue was full or a frame was too big.
    pub dropped_frames: u64,
    /// Frames or items that looked like usage and did not parse, and facts that the store refused.
    pub parse_failures: u64,
    /// Store writes that failed.
    pub write_failures: u64,
    /// When the observer started (ISO 8601).
    pub since: String,
}

/// Cheap to clone. Lives in `ProxyState`.
#[derive(Clone)]
pub struct UsageObserver {
    inner: Arc<Inner>,
}

impl UsageObserver {
    /// Observe into `store`. Starts the writer and the daily prune. Needs a tokio runtime.
    pub fn start(store: Arc<Store>) -> Self {
        let sink_store = store.clone();
        let sink: Sink = Arc::new(move |facts| sink_store.record_usage(&facts));
        let prune: Prune = Arc::new(move || {
            if store.prune_usage(now_ms(), USAGE_RETENTION_DAYS).is_err() {
                tracing::warn!(code = "usage_prune_failed", "usage prune failed");
            }
        });
        Self::start_with(sink, Some(prune))
    }

    /// The same, with a sink that the caller owns. For tests that stall or watch the writer. Needs a tokio runtime.
    pub fn start_with(sink: Sink, prune: Option<Prune>) -> Self {
        let (facts, rx) = mpsc::channel(FACT_QUEUE);
        let inner = Arc::new(Inner { stats: Stats::default(), since: now_ms(), facts });
        tokio::spawn(write_loop(rx, sink, prune, inner.clone()));
        tracing::info!(code = "usage_observer_on", "usage observer on");
        Self { inner }
    }

    /// A handle for one WebSocket connection. Spawns the task that reads its frames. Dropping the handle ends the task.
    pub fn connection(&self) -> ConnObserver {
        let (frames, rx) = mpsc::channel(FRAME_QUEUE);
        tokio::spawn(read_loop(rx, self.inner.clone()));
        ConnObserver { frames, inner: self.inner.clone() }
    }

    pub fn status(&self) -> UsageStatus {
        let stats = &self.inner.stats;
        UsageStatus {
            observing: true,
            dropped_frames: stats.dropped_frames.load(Ordering::Relaxed),
            parse_failures: stats.parse_failures.load(Ordering::Relaxed),
            write_failures: stats.write_failures.load(Ordering::Relaxed),
            since: iso(self.inner.since),
        }
    }
}

pub struct ConnObserver {
    frames: mpsc::Sender<Utf8Bytes>,
    inner: Arc<Inner>,
}

impl ConnObserver {
    /// Show a text frame from the sidecar to the observer. Never blocks. `text` is only cloned by reference.
    pub fn offer(&self, text: &Utf8Bytes) {
        if text.as_str().len() > MAX_FRAME || self.frames.try_send(text.clone()).is_err() {
            self.inner.stats.dropped_frames.fetch_add(1, Ordering::Relaxed);
        }
    }
}

async fn read_loop(mut frames: mpsc::Receiver<Utf8Bytes>, inner: Arc<Inner>) {
    let mut extractor = Extractor::default();
    while let Some(text) = frames.recv().await {
        let out = extractor.feed(text.as_str(), now_ms());
        drop(text);
        if out.failures > 0 {
            inner.stats.parse_failures.fetch_add(u64::from(out.failures), Ordering::Relaxed);
        }
        for fact in out.facts {
            if inner.facts.try_send(fact).is_err() {
                inner.stats.dropped_frames.fetch_add(1, Ordering::Relaxed);
            }
        }
        tokio::task::yield_now().await; // parsing is CPU work: let the relay tasks run
    }
}

async fn write_loop(mut facts: mpsc::Receiver<UsageFact>, sink: Sink, prune: Option<Prune>, inner: Arc<Inner>) {
    let mut daily = tokio::time::interval_at(tokio::time::Instant::now() + PRUNE_EVERY, PRUNE_EVERY);
    loop {
        tokio::select! {
            first = facts.recv() => {
                let Some(first) = first else { return };
                let mut batch = vec![first];
                while batch.len() < BATCH {
                    match facts.try_recv() {
                        Ok(fact) => batch.push(fact),
                        Err(_) => break,
                    }
                }
                let sink = sink.clone();
                match tokio::task::spawn_blocking(move || sink(batch)).await {
                    Ok(Ok(recorded)) => {
                        inner.stats.parse_failures.fetch_add(recorded.refused as u64, Ordering::Relaxed);
                    }
                    _ => {
                        inner.stats.write_failures.fetch_add(1, Ordering::Relaxed);
                        tracing::warn!(code = "usage_write_failed", "usage write failed");
                    }
                }
            }
            _ = daily.tick() => {
                if let Some(prune) = prune.clone() {
                    let _ = tokio::task::spawn_blocking(move || prune()).await;
                }
            }
        }
    }
}
