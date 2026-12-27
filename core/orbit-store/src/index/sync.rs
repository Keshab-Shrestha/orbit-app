//! One sync of one source: guard the path, walk, read what changed, write in batches, remove what is gone.
//! Runs on its own thread. The store mutex is held for one batch at a time, never for a whole walk.
//! Counts go to the log. A path of a file and the text of a file never do.
use super::{
    BATCH, MAX_TEXT_CHARS,
    docs::{self, Doc, Pending},
    parse::parse,
    walk::{self, FileRead, Limits, content_hash},
};
use crate::{
    Change, ChangeKind, Collection, Error, Result, Store,
    brain::{BrainSource, SourceStatus, load_source},
    time::now_ms,
};
use rusqlite::{Connection, params};
use std::{
    panic::{AssertUnwindSafe, catch_unwind},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

/// What one sync did. Counts only.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct SyncReport {
    /// Text files the walk found.
    pub seen: usize,
    /// Documents written (new or changed text).
    pub indexed: usize,
    pub unchanged: usize,
    pub removed: usize,
    /// Files not read: unreadable, above the size cap, not UTF-8, or a link that appeared after the walk.
    pub skipped: usize,
    /// The file cap stopped the walk. Removal of gone files is skipped then.
    pub truncated: bool,
    /// The run stopped early: the source was turned off or removed, or a newer run replaced it.
    pub canceled: bool,
}

// Top-level folders that are never a source. A folder inside them is refused too.
const SYSTEM_PREFIXES: &[&str] = &["/System", "/bin", "/sbin", "/usr", "/etc", "/private/etc", "/dev", "/cores", "/Library"];
// Folders that hold other people's folders: too broad as a source, but a folder inside them is fine.
const BROAD_EXACT: &[&str] = &["/", "/Users", "/Volumes", "/Applications", "/private", "/private/var", "/private/tmp", "/var", "/tmp"];

/// True when `real` (a real path) is `/`, the home folder itself, or a system folder.
pub(crate) fn too_broad(real: &Path, home: Option<&Path>) -> bool {
    home.is_some_and(|h| real == h)
        || BROAD_EXACT.iter().any(|p| real == Path::new(p))
        || SYSTEM_PREFIXES.iter().any(|p| real.starts_with(p))
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").filter(|h| !h.is_empty()).and_then(|h| std::fs::canonicalize(h).ok())
}

/// The folder as it is now: still the same real path, a folder, not too broad, and open for listing.
/// The error is the status and the code to store. Nothing here reads a file.
fn check_root(stored: &str) -> std::result::Result<PathBuf, (SourceStatus, &'static str)> {
    let real = std::fs::canonicalize(stored).map_err(|e| match e.kind() {
        std::io::ErrorKind::PermissionDenied => (SourceStatus::Failed, "path_not_accessible"),
        _ => (SourceStatus::Missing, "path_not_found"),
    })?;
    // The stored path is a real path. If it leads elsewhere now (a folder was swapped for a link), it is not the folder the person chose.
    if real != Path::new(stored) {
        return Err((SourceStatus::Missing, "path_not_found"));
    }
    if !real.is_dir() {
        return Err((SourceStatus::Missing, "path_not_a_folder"));
    }
    if too_broad(&real, home_dir().as_deref()) {
        return Err((SourceStatus::Failed, "path_too_broad"));
    }
    std::fs::read_dir(&real).map_err(|_| (SourceStatus::Failed, "path_not_accessible"))?;
    Ok(real)
}

fn memory_changed() -> Change {
    Change { collection: Collection::Memory, id: None, kind: ChangeKind::Updated }
}

fn source_changed(id: &str) -> Change {
    Change::new(Collection::Brain, id, ChangeKind::Updated)
}

/// Delete the documents of a source inside the caller's transaction. The caller calls `Store::scrub` after the commit.
pub(crate) fn purge_for_source(conn: &Connection, source_id: &str) -> Result<usize> {
    docs::purge_source(conn, source_id)
}

fn source_enabled(conn: &Connection, id: &str) -> Result<bool> {
    Ok(conn.query_row("SELECT COALESCE((SELECT enabled FROM brain_sources WHERE id = ?1), 0)", [id], |r| r.get::<_, bool>(0))?)
}

impl Store {
    /// Start a sync on its own thread and return the source with its run state (`syncing`). A run that already
    /// works on this source is not doubled. A disabled source is refused: it is never read.
    pub(crate) fn start_sync(self: &Arc<Self>, id: &str) -> Result<BrainSource> {
        let source = load_source(&self.lock(), id)?;
        if !source.enabled {
            return Err(Error::conflict("source_disabled", "turn this folder on before Orbit reads it"));
        }
        if let Err((status, code)) = check_root(&source.path) {
            self.set_state(id, status, Some(code))?;
            self.emit(vec![source_changed(id), memory_changed()]);
            return load_source(&self.lock(), id);
        }
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut running = self.running.lock().unwrap_or_else(|e| e.into_inner());
            if running.get(id).is_some_and(|flag| !flag.load(Ordering::SeqCst)) {
                return Ok(source);
            }
            running.insert(id.to_owned(), cancel.clone());
        }
        self.set_state(id, SourceStatus::Syncing, None)?;
        self.emit(vec![source_changed(id), memory_changed()]);
        let (store, source_id, flag) = (Arc::clone(self), id.to_owned(), cancel.clone());
        let spawned = std::thread::Builder::new().name("orbit-index".into()).spawn(move || store.run_sync(&source_id, &flag));
        if let Err(e) = spawned {
            self.unregister(id, &cancel);
            self.set_state(id, SourceStatus::Failed, Some("internal"))?;
            return Err(Error::Io(e));
        }
        load_source(&self.lock(), id)
    }

    /// The body of the reader thread. A panic or an error ends in a stored code, never in a stuck `syncing`.
    fn run_sync(&self, id: &str, cancel: &Arc<AtomicBool>) {
        let outcome = catch_unwind(AssertUnwindSafe(|| self.index_source(id, cancel)));
        self.unregister(id, cancel);
        match outcome {
            Ok(Ok(report)) => tracing::info!(
                seen = report.seen,
                indexed = report.indexed,
                unchanged = report.unchanged,
                removed = report.removed,
                skipped = report.skipped,
                truncated = report.truncated,
                canceled = report.canceled,
                "source sync finished"
            ),
            Ok(Err(err)) => {
                tracing::error!(error = %err, "source sync failed");
                let _ = self.set_state(id, SourceStatus::Failed, Some("internal"));
            }
            Err(_) => {
                tracing::error!("source sync stopped by a panic");
                let _ = self.set_state(id, SourceStatus::Failed, Some("internal"));
            }
        }
        self.emit(vec![source_changed(id), memory_changed()]);
    }

    fn unregister(&self, id: &str, cancel: &Arc<AtomicBool>) {
        let mut running = self.running.lock().unwrap_or_else(|e| e.into_inner());
        if running.get(id).is_some_and(|flag| Arc::ptr_eq(flag, cancel)) {
            running.remove(id);
        }
    }

    /// Ask the run on this source to stop. It stops before its next write.
    pub(crate) fn cancel_sync(&self, id: &str) {
        if let Some(flag) = self.running.lock().unwrap_or_else(|e| e.into_inner()).get(id) {
            flag.store(true, Ordering::SeqCst);
        }
    }

    /// Set the run state of a source that is still enabled. A source that was turned off meanwhile keeps `idle`.
    fn set_state(&self, id: &str, status: SourceStatus, code: Option<&str>) -> Result<()> {
        self.lock().execute("UPDATE brain_sources SET status = ?2, error_code = ?3 WHERE id = ?1 AND enabled = 1", params![id, status.as_str(), code])?;
        Ok(())
    }

    /// Read one source now, on this thread. The reader thread and the tests call this.
    /// The consent and the path are checked again here, at read time.
    pub fn index_source(&self, id: &str, cancel: &AtomicBool) -> Result<SyncReport> {
        let limits = &Limits::default();
        let source = load_source(&self.lock(), id)?;
        if !source.enabled {
            return Err(Error::conflict("source_disabled", "turn this folder on before Orbit reads it"));
        }
        let root = match check_root(&source.path) {
            Ok(root) => root,
            Err((status, code)) => {
                self.set_state(id, status, Some(code))?;
                return Ok(SyncReport::default());
            }
        };
        let found = walk::walk(&root, limits, cancel);
        if cancel.load(Ordering::SeqCst) {
            // The walk is partial. Nothing may be judged "gone" from it.
            return Ok(SyncReport { canceled: true, ..SyncReport::default() });
        }
        let known = docs::known(&self.lock(), id)?;
        let mut report = SyncReport { seen: found.files.len(), truncated: found.truncated, skipped: found.unreadable + found.too_large, ..SyncReport::default() };
        let mut drop_rels: Vec<String> = Vec::new();
        let mut batch: Vec<Pending> = Vec::new();
        for file in &found.files {
            if cancel.load(Ordering::SeqCst) {
                report.canceled = true;
                return Ok(report);
            }
            let old = known.get(&file.rel);
            let size = i64::try_from(file.size).unwrap_or(i64::MAX);
            if old.is_some_and(|k| k.size == size && k.mtime_ms == file.mtime_ms) {
                report.unchanged += 1;
                continue;
            }
            let bytes = match walk::read_file(&root, file, limits.max_file_bytes) {
                FileRead::Bytes(bytes) => bytes,
                FileRead::Unreadable => {
                    report.skipped += 1;
                    continue;
                }
                FileRead::TooLarge | FileRead::Escaped => {
                    report.skipped += 1;
                    drop_rels.push(file.rel.clone());
                    continue;
                }
            };
            let hash = content_hash(&bytes);
            if old.is_some_and(|k| k.hash == hash) {
                report.unchanged += 1;
                batch.push(Pending::Touch { rel: file.rel.clone(), size, mtime_ms: file.mtime_ms });
            } else if let Ok(text) = String::from_utf8(bytes) {
                report.indexed += 1;
                let parsed = parse(&file.rel, &text, MAX_TEXT_CHARS);
                batch.push(Pending::Upsert(Doc { rel: file.rel.clone(), size, mtime_ms: file.mtime_ms, hash, parsed }));
            } else {
                report.skipped += 1;
                drop_rels.push(file.rel.clone());
            }
            if batch.len() >= BATCH && !self.write_batch(id, cancel, &mut batch)? {
                report.canceled = true;
                return Ok(report);
            }
        }
        if !self.write_batch(id, cancel, &mut batch)? {
            report.canceled = true;
            return Ok(report);
        }
        // A cut walk did not see every file, so a missing path proves nothing: remove only what is known to be unreadable now.
        let mut gone = drop_rels;
        if !found.truncated {
            let seen: std::collections::HashSet<&str> = found.files.iter().map(|f| f.rel.as_str()).collect();
            gone.extend(known.keys().filter(|k| !seen.contains(k.as_str())).cloned());
        }
        match self.remove_batch(id, cancel, &gone)? {
            Some(removed) => report.removed = removed,
            None => {
                report.canceled = true;
                return Ok(report);
            }
        }
        self.finish(id, cancel, report.skipped)?;
        Ok(report)
    }

    /// Write a batch in one transaction. `false` when the source was turned off, removed or replaced: nothing is written.
    pub(crate) fn write_batch(&self, id: &str, cancel: &AtomicBool, batch: &mut Vec<Pending>) -> Result<bool> {
        if batch.is_empty() {
            return Ok(true);
        }
        {
            let mut conn = self.lock();
            if cancel.load(Ordering::SeqCst) || !source_enabled(&conn, id)? {
                batch.clear();
                return Ok(false);
            }
            let tx = conn.transaction()?;
            for pending in batch.drain(..) {
                docs::apply(&tx, id, pending)?;
            }
            tx.commit()?;
        }
        self.emit(vec![source_changed(id)]);
        Ok(true)
    }

    /// Delete documents of files that are gone. `None` when the run must stop (see `write_batch`).
    fn remove_batch(&self, id: &str, cancel: &AtomicBool, rels: &[String]) -> Result<Option<usize>> {
        if rels.is_empty() {
            return Ok(Some(0));
        }
        let removed = {
            let mut conn = self.lock();
            if cancel.load(Ordering::SeqCst) || !source_enabled(&conn, id)? {
                return Ok(None);
            }
            let tx = conn.transaction()?;
            let n = docs::remove(&tx, id, rels)?;
            tx.commit()?;
            n
        };
        if removed > 0 {
            self.scrub()?;
            self.emit(vec![source_changed(id)]);
        }
        Ok(Some(removed))
    }

    fn finish(&self, id: &str, cancel: &AtomicBool, skipped: usize) -> Result<()> {
        let conn = self.lock();
        if cancel.load(Ordering::SeqCst) {
            return Ok(());
        }
        conn.execute(
            "UPDATE brain_sources SET status = 'synced', error_code = NULL, note_count = ?2, last_sync_at = ?3, skipped_count = ?4 WHERE id = ?1 AND enabled = 1",
            params![id, docs::count(&conn, id)?, now_ms(), i64::try_from(skipped).unwrap_or(i64::MAX)],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn broad_and_system_folders_are_refused_and_a_folder_inside_a_broad_one_is_fine() {
        let home = Path::new("/Users/someone");
        for refused in ["/", "/Users", "/Users/someone", "/System/Library", "/usr", "/usr/local/share", "/etc", "/private/etc/ssh", "/bin", "/Volumes", "/private/var", "/var", "/tmp", "/Library/Preferences"] {
            assert!(too_broad(Path::new(refused), Some(home)), "{refused}");
        }
        for fine in ["/Users/someone/Documents/notes", "/Users/someone/Documents", "/private/var/folders/zz/T/x", "/Volumes/Disk/notes", "/Users/other/notes"] {
            assert!(!too_broad(Path::new(fine), Some(home)), "{fine}");
        }
        assert!(!too_broad(Path::new("/Users/someone"), None), "no home known, no home rule");
    }
}
