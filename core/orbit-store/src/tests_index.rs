//! Schema 3 and the reader of source folders (M1c, ADR-025). Every folder and store here is a temp fixture.
use super::*;
use crate::tests_memory::wait_done;
use std::{
    fs,
    os::unix::fs::{PermissionsExt, symlink},
    path::Path,
    sync::{Mutex as StdMutex, atomic::AtomicBool},
};
use tempfile::TempDir;

type Log = Arc<StdMutex<Vec<Change>>>;

fn open() -> (TempDir, Arc<Store>, Log) {
    let dir = tempfile::tempdir().unwrap();
    let log: Log = Arc::default();
    let sink = log.clone();
    let store = Arc::new(Store::open(dir.path(), Arc::new(move |c| sink.lock().unwrap().push(c))).unwrap());
    (dir, store, log)
}

fn put(root: &Path, rel: &str, text: &str) {
    let p = root.join(rel);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, text).unwrap();
}

fn patch(enabled: bool) -> SourcePatch {
    SourcePatch { enabled: Some(enabled), include_documents: None }
}

/// Add a folder as a source, turn it on and wait for the first sync.
fn enabled_source(s: &Arc<Store>, folder: &Path) -> BrainSource {
    let src = s.add_source(&folder.to_string_lossy()).unwrap();
    s.update_source(&src.id, patch(true)).unwrap();
    wait_done(s, &src.id)
}

fn sync_now(s: &Arc<Store>, id: &str) -> SyncReport {
    s.index_source(id, &AtomicBool::new(false)).unwrap()
}

/// The data file and the log as they are on disk now, without a checkpoint first.
fn raw_bytes(s: &Store) -> Vec<u8> {
    let mut all = fs::read(s.path()).unwrap();
    all.extend(fs::read(s.path().with_file_name(format!("{DB_FILE}-wal"))).unwrap_or_default());
    all
}

fn holds(bytes: &[u8], needle: &str) -> bool {
    bytes.windows(needle.len()).any(|w| w == needle.as_bytes())
}

fn count(s: &Store, table: &str) -> i64 {
    s.lock().query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0)).unwrap()
}

fn fts_ok(s: &Store) {
    s.lock().execute("INSERT INTO brain_doc_fts (brain_doc_fts, rank) VALUES ('integrity-check', 1)", []).expect("the document index equals the documents");
}

fn docs(s: &Store) -> Vec<BrainNode> {
    s.brain_graph().unwrap().nodes.into_iter().filter(|n| n.kind == BrainNodeKind::Source).collect()
}

fn mtimes(root: &Path) -> Vec<(String, std::time::SystemTime)> {
    let mut out = vec![(".".to_owned(), fs::metadata(root).unwrap().modified().unwrap())];
    for e in fs::read_dir(root).unwrap().flatten() {
        out.push((e.file_name().to_string_lossy().into_owned(), e.metadata().unwrap().modified().unwrap()));
    }
    out.sort();
    out
}

#[test]
fn a_schema_2_file_moves_to_schema_3_with_a_backup_and_keeps_its_data() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    let folder = tempfile::tempdir().unwrap();
    let (note, src) = {
        let v2 = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..2]).unwrap();
        assert_eq!(v2.schema_version().unwrap(), 2);
        let n = v2.create_note(NewNote { title: "Kept".into(), body: "body".into() }).unwrap();
        let id = new_id();
        v2.lock().execute("INSERT INTO brain_sources (id, path, created_at) VALUES (?1, ?2, 1)", rusqlite::params![id, fs::canonicalize(folder.path()).unwrap().to_string_lossy()]).unwrap();
        (n, id)
    };
    let s = Arc::new(Store::open(dir.path(), noop.clone()).unwrap());
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    let g = s.brain_graph().unwrap();
    assert_eq!(g.nodes, std::slice::from_ref(&note));
    assert_eq!((g.sources[0].id.as_str(), g.sources[0].enabled, g.sources[0].skipped_count, g.sources[0].error_code.clone()), (src.as_str(), false, 0, None));
    let backup = dir.path().join(format!("{DB_FILE}.pre-v2"));
    assert_eq!(fs::metadata(&backup).unwrap().permissions().mode() & 0o777, 0o600);
    let b = rusqlite::Connection::open(&backup).unwrap();
    let has = |name: &str| b.query_row("SELECT COUNT(*) FROM sqlite_master WHERE name = ?1", [name], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!((has("brain_documents"), has("brain_doc_fts"), has("brain_notes")), (0, 0, 1), "the backup is a schema 2 file");
    assert_eq!(wait_done(&s, &src).status, SourceStatus::Idle);
    assert_eq!(s.search_notes("body").unwrap().len(), 1);
    fts_ok(&s);
    drop(s);
    assert!(matches!(Store::open_with(dir.path(), noop, &MIGRATIONS[..2]), Err(Error::SchemaTooNew { found: LATEST_SCHEMA_VERSION, known: 2 })), "an older build refuses a newer file");
}

#[test]
fn a_run_that_was_killed_leaves_a_store_that_opens_without_a_stuck_status() {
    let dir = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let (a, b) = {
        let s = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
        let a = s.add_source(&folder.path().to_string_lossy()).unwrap();
        let b = s.add_source(&other.path().to_string_lossy()).unwrap();
        s.lock().execute("UPDATE brain_sources SET status = 'syncing' WHERE id = ?1", [&a.id]).unwrap();
        s.lock().execute("UPDATE brain_sources SET status = 'syncing', last_sync_at = 5 WHERE id = ?1", [&b.id]).unwrap();
        (a, b)
    };
    let s = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
    let status = |id: &str| s.brain_graph().unwrap().sources.into_iter().find(|x| x.id == id).unwrap().status;
    assert_eq!((status(&a.id), status(&b.id)), (SourceStatus::Idle, SourceStatus::Synced));
    assert!(!s.memory_status().unwrap().indexing);
}

#[test]
fn enabling_reads_the_files_and_fills_the_graph_the_search_and_the_status() {
    let (_d, s, log) = open();
    let folder = tempfile::tempdir().unwrap();
    let f = folder.path();
    put(f, "a.md", "---\ntitle: Alpha Doc\ntags: [garden, \"Plan\"]\n---\n# Ignored heading\nSee [[Beta]] and [[Beta|the second]] and [[Nowhere Yet]] and [c](sub/c.md) and [x](missing.md).");
    put(f, "Beta.md", "# Beta heading\nthe body has zebrafish in it");
    put(f, "sub/c.md", "links back to [[Alpha Doc]]");
    put(f, "notes.txt", "plain text about a quokka");
    for skipped in ["code.rs", "doc.pdf", ".hidden.md", ".git/x.md", ".obsidian/y.md", "node_modules/z.md", "target/t.md"] {
        put(f, skipped, "NEVER-READ-THIS");
    }
    let manual = s.create_note(NewNote { title: "Manual".into(), body: "points at [[Alpha Doc]] and [[beta]]".into() }).unwrap();
    log.lock().unwrap().clear();
    let before = mtimes(f);
    let src = s.add_source(&f.to_string_lossy()).unwrap();
    let on = s.update_source(&src.id, patch(true)).unwrap();
    assert!(matches!(on.status, SourceStatus::Syncing | SourceStatus::Synced), "the call returns with the run state");
    let done = wait_done(&s, &src.id);
    assert_eq!((done.status, done.note_count, done.skipped_count, done.error_code.clone()), (SourceStatus::Synced, 4, 0, None));
    assert!(done.last_sync_at.is_some());
    assert_eq!(mtimes(f), before, "the folder is not touched");
    assert!(!holds(&raw_bytes(&s), "NEVER-READ-THIS"));

    let g = s.brain_graph().unwrap();
    let doc = |path: &str| g.nodes.iter().find(|n| n.path.as_deref() == Some(path)).unwrap_or_else(|| panic!("no node for {path}"));
    let titles: Vec<_> = docs(&s).into_iter().map(|n| n.title).collect();
    assert_eq!(titles, ["Beta heading", "Alpha Doc", "notes", "c"], "by path");
    assert!(g.nodes.iter().filter(|n| n.kind == BrainNodeKind::Source).all(|n| n.source_id.as_deref() == Some(src.id.as_str()) && n.snippet.is_none()));
    let edges_from = |id: &str| g.edges.iter().filter(|e| e.from == id).map(|e| (e.target_title.as_str(), e.to.as_deref(), e.resolved)).collect::<Vec<_>>();
    assert_eq!(
        edges_from(&doc("a.md").id),
        [("Beta", Some(doc("Beta.md").id.as_str()), true), ("Nowhere Yet", None, false), ("c", Some(doc("sub/c.md").id.as_str()), true), ("missing", None, false)]
    );
    assert_eq!(edges_from(&doc("sub/c.md").id), [("Alpha Doc", Some(doc("a.md").id.as_str()), true)]);
    assert_eq!(edges_from(&manual.id), [("Alpha Doc", Some(doc("a.md").id.as_str()), true), ("beta", Some(doc("Beta.md").id.as_str()), true)]);

    let hits = s.search_notes("zebra").unwrap();
    assert_eq!(hits.len(), 1);
    let hit = &hits[0];
    assert_eq!((hit.kind, hit.path.as_deref(), hit.source_id.as_deref()), (BrainNodeKind::Source, Some("Beta.md"), Some(src.id.as_str())));
    assert!(hit.snippet.as_deref().unwrap().contains("zebrafish"));
    assert_eq!(s.search_notes("garden").unwrap()[0].path.as_deref(), Some("a.md"), "tags are searched");
    assert_eq!(s.search_notes("quokka").unwrap()[0].path.as_deref(), Some("notes.txt"));
    assert!(s.search_notes("NEVER").unwrap().is_empty());
    let alpha = s.search_notes("alpha").unwrap();
    assert_eq!(alpha[0].id, manual.id, "notes come first, then documents");
    let mut alpha_paths: Vec<_> = alpha[1..].iter().filter_map(|n| n.path.as_deref()).collect();
    alpha_paths.sort_unstable();
    assert_eq!(alpha_paths, ["a.md", "sub/c.md"]);
    assert_eq!(s.search_notes("").unwrap().len(), 1, "an empty query lists notes only");
    fts_ok(&s);

    let m = s.memory_status().unwrap();
    assert!(!m.indexing && m.last_indexed_at.is_some());
    let seen: Vec<_> = log.lock().unwrap().iter().map(|c| (c.collection, c.kind, c.id.is_some())).collect();
    assert!(seen.contains(&(Collection::Brain, ChangeKind::Updated, true)) && seen.contains(&(Collection::Memory, ChangeKind::Updated, false)));
    let json = serde_json::to_value(&g.sources[0]).unwrap();
    assert_eq!((json["skippedCount"].as_u64(), json["errorCode"].clone()), (Some(0), serde_json::Value::Null));
    assert!(serde_json::to_value(&g.nodes[0]).unwrap().get("path").is_none(), "a note has no path field");
}

#[test]
fn a_source_that_is_off_is_never_read() {
    let (_d, s, _) = open();
    let folder = tempfile::tempdir().unwrap();
    put(folder.path(), "a.md", "OFF-SECRET zebra");
    let src = s.add_source(&folder.path().to_string_lossy()).unwrap();
    assert!(matches!(s.index_source(&src.id, &AtomicBool::new(false)), Err(Error::Conflict { code: "source_disabled", .. })));
    assert!(matches!(s.sync_source(&src.id), Err(Error::Conflict { code: "source_disabled", .. })));
    assert_eq!((count(&s, "brain_documents"), docs(&s).len()), (0, 0));
    assert!(!holds(&raw_bytes(&s), "OFF-SECRET"));
    // Even a row that stays in the file is hidden while the source is off.
    s.update_source(&src.id, patch(true)).unwrap();
    wait_done(&s, &src.id);
    assert_eq!(docs(&s).len(), 1);
    s.lock().execute("UPDATE brain_sources SET enabled = 0", []).unwrap();
    assert!(docs(&s).is_empty() && s.search_notes("zebra").unwrap().is_empty());
}

#[test]
fn turning_a_source_off_or_removing_it_deletes_what_orbit_learned_from_file_and_log() {
    for remove in [false, true] {
        let (_d, s, _) = open();
        let folder = tempfile::tempdir().unwrap();
        put(folder.path(), "a.md", "---\ntitle: ZQXTITLE\ntags: [zqxtag]\n---\nZQXBODY with [[ZQXLINK]] and a long enough text\n");
        put(folder.path(), "sub/b.md", &format!("ZQXOTHER {}", "filler ".repeat(3000)));
        let before = mtimes(folder.path());
        let src = enabled_source(&s, folder.path());
        assert_eq!(src.note_count, 2);
        let on = raw_bytes(&s);
        for needle in ["ZQXTITLE", "ZQXBODY", "ZQXLINK", "ZQXOTHER"] {
            assert!(holds(&on, needle), "the test must see {needle} while the source is on");
        }
        if remove {
            s.remove_source(&src.id).unwrap();
        } else {
            let off = s.update_source(&src.id, patch(false)).unwrap();
            assert_eq!((off.enabled, off.status, off.note_count, off.last_sync_at, off.skipped_count, off.error_code), (false, SourceStatus::Idle, 0, None, 0, None));
        }
        assert_eq!((count(&s, "brain_documents"), count(&s, "brain_doc_links")), (0, 0));
        assert!(docs(&s).is_empty() && s.search_notes("zqxbody").unwrap().is_empty() && s.search_notes("zqxtag").unwrap().is_empty());
        let off = raw_bytes(&s);
        for needle in ["ZQXTITLE", "ZQXBODY", "ZQXLINK", "ZQXOTHER", "zqxtag", "filler filler"] {
            assert!(!holds(&off, needle), "{needle} is still in the data file or the log (remove: {remove})");
        }
        fts_ok(&s);
        assert_eq!(mtimes(folder.path()), before, "the folder is not touched");
        assert!(fs::read_to_string(folder.path().join("a.md")).unwrap().contains("ZQXBODY"), "the file is unchanged");
    }
}

#[test]
fn a_deleted_file_and_a_changed_file_follow_the_folder() {
    let (_d, s, _) = open();
    let folder = tempfile::tempdir().unwrap();
    let f = folder.path();
    put(f, "keep.md", "# Keep\nstays here");
    put(f, "gone.md", "# Gone\nGONEWORD lives here");
    put(f, "edit.md", "# Edit\nOLDWORD first version");
    let src = enabled_source(&s, f);
    assert_eq!(src.note_count, 3);
    // Nothing changed: nothing is read again.
    let again = sync_now(&s, &src.id);
    assert_eq!((again.seen, again.unchanged, again.indexed, again.removed), (3, 3, 0, 0));
    // Only the time changed: the row stays (same hash), no new index entry.
    let later = std::time::SystemTime::now() + std::time::Duration::from_secs(120);
    fs::File::options().write(true).open(f.join("keep.md")).unwrap().set_modified(later).unwrap();
    let touched = sync_now(&s, &src.id);
    assert_eq!((touched.unchanged, touched.indexed), (3, 0));
    assert_eq!(sync_now(&s, &src.id).unchanged, 3, "the new time was stored");
    // One edit, one delete, one new file.
    put(f, "edit.md", "# Edit\nNEWWORD second version with more text");
    fs::remove_file(f.join("gone.md")).unwrap();
    put(f, "new.md", "# New\nFRESHWORD");
    let r = sync_now(&s, &src.id);
    assert_eq!((r.indexed, r.removed, r.unchanged), (2, 1, 1));
    assert!(!r.truncated && !r.canceled);
    let titles: Vec<_> = docs(&s).into_iter().map(|n| n.title).collect();
    assert_eq!(titles, ["Edit", "Keep", "New"]);
    assert_eq!(s.search_notes("newword").unwrap().len(), 1);
    assert!(s.search_notes("oldword").unwrap().is_empty(), "the old text left the index");
    assert!(s.search_notes("goneword").unwrap().is_empty());
    assert!(!holds(&raw_bytes(&s), "GONEWORD"), "a deleted file is a real delete in the data file and the log");
    assert_eq!(s.brain_graph().unwrap().sources[0].note_count, 3);
    fts_ok(&s);
    // A file that is too large now is dropped, and so is one that is not UTF-8.
    put(f, "edit.md", &"x".repeat(1024 * 1024 + 1));
    fs::write(f.join("new.md"), [0xff, 0xfe, 0x41]).unwrap();
    let r = sync_now(&s, &src.id);
    assert_eq!((r.removed, r.skipped), (2, 2));
    assert_eq!(docs(&s).len(), 1);
    assert_eq!(s.brain_graph().unwrap().sources[0].skipped_count, 2);
}

#[test]
fn the_caps_hold() {
    let (_d, s, _) = open();
    let folder = tempfile::tempdir().unwrap();
    let f = folder.path();
    put(f, "exact.md", &"e".repeat(1024 * 1024));
    put(f, "toolarge.md", &"t".repeat(1024 * 1024 + 1));
    put(f, "long.txt", &"日本語 ".repeat(20_000));
    fs::write(f.join("binary.md"), [0xff, 0xfe, 0xfd]).unwrap();
    fs::write(f.join("locked.md"), "locked").unwrap();
    fs::set_permissions(f.join("locked.md"), fs::Permissions::from_mode(0o000)).unwrap();
    let deep12 = (1..=12).map(|i| format!("d{i}")).collect::<Vec<_>>().join("/");
    put(f, &format!("{deep12}/in.md"), "depth twelve");
    put(f, &format!("{deep12}/d13/out.md"), "depth thirteen");
    let src = enabled_source(&s, f);
    fs::set_permissions(f.join("locked.md"), fs::Permissions::from_mode(0o644)).unwrap();
    let paths: Vec<_> = docs(&s).into_iter().filter_map(|n| n.path).collect();
    assert!(paths.contains(&"exact.md".to_owned()) && paths.contains(&format!("{deep12}/in.md")));
    assert!(!paths.contains(&"toolarge.md".to_owned()) && !paths.contains(&"binary.md".to_owned()) && !paths.iter().any(|p| p.ends_with("out.md")));
    // Too large, not UTF-8, and (unless the user is root) unreadable: counted, not fatal.
    assert!((2..=3).contains(&src.skipped_count), "skipped {}", src.skipped_count);
    assert_eq!(src.status, SourceStatus::Synced);
    let kept: i64 = s.lock().query_row("SELECT length(body) FROM brain_documents WHERE rel_path = 'long.txt'", [], |r| r.get(0)).unwrap();
    assert_eq!(kept, 50_000, "the text is cut to 50 000 characters");
    let node = docs(&s).into_iter().find(|n| n.path.as_deref() == Some("long.txt")).unwrap();
    assert_eq!(node.body.chars().count(), 400, "the graph carries an excerpt");
}

#[test]
fn the_file_cap_stops_at_5000_and_keeps_what_it_has() {
    let (_d, s, _) = open();
    let folder = tempfile::tempdir().unwrap();
    for i in 0..5001 {
        fs::write(folder.path().join(format!("f{i:04}.md")), format!("note number {i}")).unwrap();
    }
    let src = enabled_source(&s, folder.path());
    assert_eq!(src.note_count, 5000);
    fs::remove_file(folder.path().join("f0000.md")).unwrap();
    let r = sync_now(&s, &src.id);
    assert!(!r.truncated, "5000 files are left, the cap is not reached");
    assert_eq!((r.removed, r.seen), (1, 5000));
}

#[test]
fn links_that_leave_the_folder_are_never_followed() {
    let (_d, s, _) = open();
    let outside = tempfile::tempdir().unwrap();
    put(outside.path(), "stolen.md", "OUTSIDE-SECRET");
    put(outside.path(), "deep/also.md", "OUTSIDE-SECRET");
    let folder = tempfile::tempdir().unwrap();
    let f = folder.path();
    put(f, "ok.md", "inside [[stolen]] and [s](../escape.md)");
    symlink(outside.path(), f.join("dirlink")).unwrap();
    symlink(outside.path().join("stolen.md"), f.join("filelink.md")).unwrap();
    symlink(f, f.join("loop")).unwrap();
    let src = enabled_source(&s, f);
    assert_eq!(src.note_count, 1);
    assert!(!holds(&raw_bytes(&s), "OUTSIDE-SECRET"));
    assert!(s.search_notes("outside").unwrap().is_empty());
    let g = s.brain_graph().unwrap();
    assert!(g.edges.iter().all(|e| !e.resolved), "a link to a file outside the folder stays a ghost");
}

#[test]
fn the_path_is_checked_again_when_the_folder_is_read() {
    let (_d, s, _) = open();
    for broad in ["/", "/usr", "/System", "/etc"] {
        match s.add_source(broad) {
            Err(Error::Rejected { code: "path_too_broad", .. }) => {}
            other => panic!("{broad}: expected path_too_broad, got {:?}", other.map(|x| x.path)),
        }
    }
    let folder = tempfile::tempdir().unwrap();
    put(folder.path(), "a.md", "BROAD-SECRET");
    let src = s.add_source(&folder.path().to_string_lossy()).unwrap();
    s.lock().execute("UPDATE brain_sources SET enabled = 1, path = '/usr' WHERE id = ?1", [&src.id]).unwrap();
    let r = s.sync_source(&src.id).unwrap();
    assert_eq!((r.status, r.error_code.as_deref()), (SourceStatus::Failed, Some("path_too_broad")));
    // A real path that now leads elsewhere is not the folder the person chose.
    let moved = tempfile::tempdir().unwrap();
    let real = fs::canonicalize(folder.path()).unwrap();
    s.lock().execute("UPDATE brain_sources SET path = ?2 WHERE id = ?1", rusqlite::params![src.id, real.to_string_lossy()]).unwrap();
    fs::remove_dir_all(&real).unwrap();
    symlink(moved.path(), &real).unwrap();
    let r = s.sync_source(&src.id).unwrap();
    assert_eq!((r.status, r.error_code.as_deref()), (SourceStatus::Missing, Some("path_not_found")));
    assert_eq!(count(&s, "brain_documents"), 0);
    assert!(!holds(&raw_bytes(&s), "BROAD-SECRET"));
    fs::remove_file(&real).unwrap();
}

#[test]
fn a_folder_that_macos_refuses_reports_path_not_accessible() {
    let (_d, s, _) = open();
    let parent = tempfile::tempdir().unwrap();
    let locked = parent.path().join("locked");
    fs::create_dir(&locked).unwrap();
    let src = s.add_source(&locked.to_string_lossy()).unwrap();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
    let on = s.update_source(&src.id, patch(true)).unwrap();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
    if on.status == SourceStatus::Failed {
        assert_eq!(on.error_code.as_deref(), Some("path_not_accessible"));
    } else {
        // The user is root: the folder opens anyway.
        assert!(matches!(wait_done(&s, &src.id).status, SourceStatus::Synced));
    }
}

#[test]
fn one_sync_runs_per_source_and_turning_it_off_cancels_it() {
    let (_d, s, _) = open();
    let folder = tempfile::tempdir().unwrap();
    put(folder.path(), "a.md", "text");
    let src = s.add_source(&folder.path().to_string_lossy()).unwrap();
    s.lock().execute("UPDATE brain_sources SET enabled = 1 WHERE id = ?1", [&src.id]).unwrap();
    // A run is registered: a second request does not start another one.
    let flag = Arc::new(AtomicBool::new(false));
    s.running.lock().unwrap().insert(src.id.clone(), flag.clone());
    let second = s.sync_source(&src.id).unwrap();
    assert_eq!(second.status, SourceStatus::Idle, "no second run started");
    assert!(Arc::ptr_eq(&s.running.lock().unwrap()[&src.id], &flag));
    // Turning the source off cancels the registered run and deletes the documents.
    s.update_source(&src.id, patch(false)).unwrap();
    assert!(flag.load(std::sync::atomic::Ordering::SeqCst));
    // A canceled run writes nothing, and a run that was canceled can be replaced by a new one.
    s.running.lock().unwrap().clear();
    s.lock().execute("UPDATE brain_sources SET enabled = 1 WHERE id = ?1", [&src.id]).unwrap();
    let stop = AtomicBool::new(true);
    let report = s.index_source(&src.id, &stop).unwrap();
    assert!(report.canceled && count(&s, "brain_documents") == 0);
    s.running.lock().unwrap().insert(src.id.clone(), flag);
    let fresh = s.sync_source(&src.id).unwrap();
    assert!(matches!(fresh.status, SourceStatus::Syncing | SourceStatus::Synced), "the canceled run is replaced");
    assert_eq!(wait_done(&s, &src.id).note_count, 1);
}

#[test]
fn a_run_that_loses_the_source_writes_nothing() {
    let (_d, s, _) = open();
    let folder = tempfile::tempdir().unwrap();
    put(folder.path(), "f.md", "LATE-WRITE");
    let src = s.add_source(&folder.path().to_string_lossy()).unwrap();
    s.lock().execute("UPDATE brain_sources SET enabled = 1 WHERE id = ?1", [&src.id]).unwrap();
    s.remove_source(&src.id).unwrap();
    assert!(matches!(s.index_source(&src.id, &AtomicBool::new(false)), Err(Error::NotFound { .. })));
    // Disabled in the middle: the next batch sees `enabled = 0` and stops.
    let src = s.add_source(&folder.path().to_string_lossy()).unwrap();
    s.lock().execute("UPDATE brain_sources SET enabled = 1 WHERE id = ?1", [&src.id]).unwrap();
    let mut batch = vec![docs_pending()];
    s.lock().execute("UPDATE brain_sources SET enabled = 0 WHERE id = ?1", [&src.id]).unwrap();
    assert!(!s.write_batch(&src.id, &AtomicBool::new(false), &mut batch).unwrap());
    assert!(batch.is_empty() && count(&s, "brain_documents") == 0);
}

fn docs_pending() -> crate::index::Pending {
    use crate::index::{Doc, Pending, parse_for_test};
    Pending::Upsert(Doc { rel: "x.md".into(), size: 1, mtime_ms: 1, hash: "h".into(), parsed: parse_for_test("x.md", "LATE-WRITE", 100) })
}

#[test]
fn the_reader_never_writes_into_the_folder_even_when_it_is_read_only() {
    let (_d, s, _) = open();
    let parent = tempfile::tempdir().unwrap();
    let f = parent.path().join("ro");
    put(&f, "a.md", "read only folder");
    fs::set_permissions(f.join("a.md"), fs::Permissions::from_mode(0o444)).unwrap();
    fs::set_permissions(&f, fs::Permissions::from_mode(0o555)).unwrap();
    let before = mtimes(&f);
    let src = enabled_source(&s, &f);
    fs::set_permissions(&f, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!((src.status, src.note_count), (SourceStatus::Synced, 1));
    assert_eq!(mtimes(&f), before);
    let names: Vec<_> = fs::read_dir(&f).unwrap().flatten().map(|e| e.file_name()).collect();
    assert_eq!(names.len(), 1, "no file was added");
}

#[test]
fn removing_or_turning_off_a_source_and_a_deleted_file_delete_the_document_vectors() {
    use crate::tests_memory::{embed, embedded};
    for how in ["remove", "off", "file"] {
        let (_d, s, _) = open();
        let (gone, kept) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        put(gone.path(), "a.md", "# A\nfirst");
        put(gone.path(), "b.md", "# B\nsecond");
        put(kept.path(), "c.md", "# C\nthird");
        let src = enabled_source(&s, gone.path());
        enabled_source(&s, kept.path());
        let ids = |s: &Store| docs(s).into_iter().map(|n| (n.title, n.id)).collect::<std::collections::BTreeMap<_, _>>();
        let all = ids(&s);
        let note = s.create_note(crate::NewNote { title: "N".into(), body: "n".into() }).unwrap();
        embed(&s, &[&all["A"], &all["B"], &all["C"], &note.id]);
        let mut want = match how {
            "remove" => {
                s.remove_source(&src.id).unwrap();
                vec![all["C"].clone(), note.id]
            }
            "off" => {
                s.update_source(&src.id, patch(false)).unwrap();
                vec![all["C"].clone(), note.id]
            }
            _ => {
                fs::remove_file(gone.path().join("a.md")).unwrap();
                assert_eq!(sync_now(&s, &src.id).removed, 1);
                vec![all["B"].clone(), all["C"].clone(), note.id]
            }
        };
        want.sort();
        assert_eq!(embedded(&s), want, "{how}");
    }
}
