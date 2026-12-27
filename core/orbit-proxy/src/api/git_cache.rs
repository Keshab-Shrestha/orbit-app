//! Cache for the git block of Home (stale-while-revalidate). A cold `git` run on a big repository takes seconds, so Home must not wait for it.
//! Key: the project folders (names and roots, sorted) and the time zone offset. Value: the structured `Snapshot` and the time it was made.
//! Age under `FRESH_SECONDS`: answer from the cache. Age under `MAX_SECONDS`: answer from the cache and start ONE background refresh.
//! Older, or no entry: run git and wait. A refresh that fails keeps the old entry. A new day makes an entry stale, because the
//! day counts move. The caller gives `now` and the day, so a test can use a fake clock and a fake runner. The cache holds no text for a log.
use super::git_activity::{Folder, Snapshot};
use std::{collections::HashMap, future::Future, sync::Arc};
use tokio::sync::Mutex;

pub const FRESH_SECONDS: i64 = 60;
pub const MAX_SECONDS: i64 = 3600;

/// How an answer was made. The log line names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Served {
    Fresh,
    Stale,
    Cold,
}

impl Served {
    pub fn name(self) -> &'static str {
        match self {
            Served::Fresh => "fresh",
            Served::Stale => "stale",
            Served::Cold => "cold",
        }
    }
}

struct Entry {
    snapshot: Arc<Snapshot>,
    made_at: i64,
    refreshing: bool,
}

#[derive(Clone, Default)]
pub struct GitCache {
    entries: Arc<Mutex<HashMap<String, Entry>>>,
}

/// The key of a folder list. Sort the folders first: the order of the sidecar must not matter.
pub fn key(folders: &[Folder], tz_offset_min: i64) -> String {
    let mut parts: Vec<String> = folders.iter().map(|f| format!("{}\0{}", f.name, f.root)).collect();
    parts.sort();
    format!("{tz_offset_min}\u{1}{}", parts.join("\u{1}"))
}

impl GitCache {
    /// The snapshot for `key`. `run` runs git (it may fail with `None`). `now` and `today` are the clock of the caller.
    pub async fn get<F, Fut>(&self, key: String, now: i64, today: i64, run: F) -> (Arc<Snapshot>, Served)
    where
        F: FnOnce() -> Fut + Send + 'static,
        Fut: Future<Output = Option<Snapshot>> + Send + 'static,
    {
        {
            let mut map = self.entries.lock().await;
            if let Some(entry) = map.get_mut(&key) {
                let age = now - entry.made_at;
                if age < FRESH_SECONDS && entry.snapshot.today == today {
                    return (entry.snapshot.clone(), Served::Fresh);
                }
                if age < MAX_SECONDS {
                    if !entry.refreshing {
                        entry.refreshing = true;
                        let (cache, key) = (self.clone(), key.clone());
                        tokio::spawn(async move { cache.finish(key, now, run().await).await });
                    }
                    return (entry.snapshot.clone(), Served::Stale);
                }
            }
        }
        // ponytail: two cold requests for one key both run git; the second store wins. Add a lock per key if that costs.
        match run().await {
            Some(snapshot) => {
                let snapshot = Arc::new(snapshot);
                self.entries.lock().await.insert(key, Entry { snapshot: snapshot.clone(), made_at: now, refreshing: false });
                (snapshot, Served::Cold)
            }
            None => (Arc::new(Snapshot { today, ..Snapshot::default() }), Served::Cold),
        }
    }

    /// A refresh ended: keep the new snapshot, or the old one when git failed.
    async fn finish(&self, key: String, now: i64, result: Option<Snapshot>) {
        let mut map = self.entries.lock().await;
        let Some(entry) = map.get_mut(&key) else { return };
        entry.refreshing = false;
        if let Some(snapshot) = result {
            entry.snapshot = Arc::new(snapshot);
            entry.made_at = now;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::git_activity::CALENDAR_DAYS;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    fn snap(today: i64, marker: u32) -> Snapshot {
        let mut commits = [0u32; CALENDAR_DAYS];
        commits[CALENDAR_DAYS - 1] = marker;
        Snapshot { branches: Vec::new(), commits, today }
    }

    /// A runner that counts its runs and gives `marker`, or fails when `marker` is 0.
    fn runner(count: &Arc<AtomicUsize>, today: i64, marker: u32, delay_ms: u64) -> impl FnOnce() -> std::pin::Pin<Box<dyn Future<Output = Option<Snapshot>> + Send>> + Send + 'static {
        let count = count.clone();
        move || {
            Box::pin(async move {
                count.fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                (marker != 0).then(|| snap(today, marker))
            })
        }
    }

    async fn settle() {
        tokio::time::sleep(Duration::from_millis(60)).await;
    }

    #[tokio::test]
    async fn a_second_call_within_60_seconds_runs_no_git() {
        let (cache, runs) = (GitCache::default(), Arc::new(AtomicUsize::new(0)));
        let (_, how) = cache.get("k".into(), 1000, 5, runner(&runs, 5, 1, 0)).await;
        let (s, how2) = cache.get("k".into(), 1059, 5, runner(&runs, 5, 2, 0)).await;
        assert_eq!((how, how2, runs.load(Ordering::SeqCst), s.commits[CALENDAR_DAYS - 1]), (Served::Cold, Served::Fresh, 1, 1));
    }

    #[tokio::test]
    async fn a_stale_entry_answers_at_once_and_refreshes_once() {
        let (cache, runs) = (GitCache::default(), Arc::new(AtomicUsize::new(0)));
        cache.get("k".into(), 1000, 5, runner(&runs, 5, 1, 0)).await;
        let (s, how) = cache.get("k".into(), 1100, 5, runner(&runs, 5, 2, 0)).await;
        assert_eq!((how, s.commits[CALENDAR_DAYS - 1]), (Served::Stale, 1), "the old data comes back at once");
        settle().await;
        assert_eq!(runs.load(Ordering::SeqCst), 2);
        let (s, how) = cache.get("k".into(), 1101, 5, runner(&runs, 5, 3, 0)).await;
        assert_eq!((how, s.commits[CALENDAR_DAYS - 1], runs.load(Ordering::SeqCst)), (Served::Fresh, 2, 2), "the refresh is stored");
    }

    #[tokio::test]
    async fn a_failing_refresh_keeps_the_old_entry() {
        let (cache, runs) = (GitCache::default(), Arc::new(AtomicUsize::new(0)));
        cache.get("k".into(), 1000, 5, runner(&runs, 5, 1, 0)).await;
        cache.get("k".into(), 1100, 5, runner(&runs, 5, 0, 0)).await;
        settle().await;
        let (s, how) = cache.get("k".into(), 1101, 5, runner(&runs, 5, 0, 0)).await;
        assert_eq!((how, s.commits[CALENDAR_DAYS - 1]), (Served::Stale, 1), "the old entry stays, and it asks for a new refresh");
    }

    #[tokio::test]
    async fn an_entry_older_than_one_hour_runs_git_now() {
        let (cache, runs) = (GitCache::default(), Arc::new(AtomicUsize::new(0)));
        cache.get("k".into(), 1000, 5, runner(&runs, 5, 1, 0)).await;
        let (s, how) = cache.get("k".into(), 1000 + MAX_SECONDS, 5, runner(&runs, 5, 2, 0)).await;
        assert_eq!((how, s.commits[CALENDAR_DAYS - 1]), (Served::Cold, 2));
    }

    #[tokio::test]
    async fn a_new_day_makes_a_fresh_entry_stale() {
        let (cache, runs) = (GitCache::default(), Arc::new(AtomicUsize::new(0)));
        cache.get("k".into(), 1000, 5, runner(&runs, 5, 1, 0)).await;
        let (_, how) = cache.get("k".into(), 1010, 6, runner(&runs, 6, 2, 0)).await;
        assert_eq!(how, Served::Stale);
        settle().await;
        assert_eq!(runs.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn two_concurrent_stale_requests_start_one_refresh() {
        let (cache, runs) = (GitCache::default(), Arc::new(AtomicUsize::new(0)));
        cache.get("k".into(), 1000, 5, runner(&runs, 5, 1, 0)).await;
        let (a, b) = tokio::join!(
            cache.get("k".into(), 1100, 5, runner(&runs, 5, 2, 100)),
            cache.get("k".into(), 1100, 5, runner(&runs, 5, 3, 100)),
        );
        assert_eq!((a.1, b.1), (Served::Stale, Served::Stale));
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(runs.load(Ordering::SeqCst), 2, "one cold run and one refresh");
    }

    #[test]
    fn the_key_follows_the_folder_list_and_the_time_zone() {
        let f = |n: &str, r: &str| Folder { name: n.into(), root: r.into() };
        let a = key(&[f("A", "/a"), f("B", "/b")], 540);
        assert_eq!(a, key(&[f("B", "/b"), f("A", "/a")], 540), "order does not matter");
        assert_ne!(a, key(&[f("A", "/a")], 540), "a removed project");
        assert_ne!(a, key(&[f("A2", "/a"), f("B", "/b")], 540), "a renamed project");
        assert_ne!(a, key(&[f("A", "/a"), f("B", "/b")], 0), "the time zone");
    }

    #[test]
    fn labels_are_made_for_the_current_now() {
        use super::super::git_activity::{Branch, render};
        let snapshot = Snapshot {
            branches: vec![Branch { project: "P".into(), name: "main".into(), author: "Ada".into(), pushed: true, subject: "Fix".into(), at: 10_000 }],
            commits: [0; CALENDAR_DAYS],
            today: 0,
        };
        assert_eq!(render(&snapshot, 10_000 + 120)["branches"][0]["lastCommit"], "Fix (2m ago)");
        assert_eq!(render(&snapshot, 10_000 + 3 * 3600)["branches"][0]["lastCommit"], "Fix (3h ago)");
    }
}
