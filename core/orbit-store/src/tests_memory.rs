//! Schema 2 (ADR-024): migration from a schema 1 file, memory, suggestions, brain notes, search, graph, sources.
use super::*;
use std::sync::Mutex as StdMutex;
use tempfile::TempDir;

type Log = Arc<StdMutex<Vec<Change>>>;

fn open() -> (TempDir, Arc<Store>, Log) {
    let dir = tempfile::tempdir().unwrap();
    let log: Log = Arc::default();
    let sink = log.clone();
    let store = Arc::new(Store::open(dir.path(), Arc::new(move |c| sink.lock().unwrap().push(c))).unwrap());
    (dir, store, log)
}

fn item(text: &str, kind: &str) -> NewMemoryItem {
    serde_json::from_value(serde_json::json!({"text": text, "kind": kind})).unwrap()
}

fn fact(s: &Store, text: &str) -> MemoryItem {
    s.add_memory(item(text, "fact")).unwrap()
}

fn note(title: &str, body: &str) -> NewNote {
    NewNote { title: title.into(), body: body.into() }
}

fn seen(log: &Log) -> Vec<(Collection, ChangeKind, bool)> {
    log.lock().unwrap().drain(..).map(|c| (c.collection, c.kind, c.id.is_some())).collect()
}

/// All bytes of the data file and its WAL. A checkpoint first, so nothing waits in the log.
fn file_bytes(s: &Store) -> Vec<u8> {
    s.lock().query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(())).unwrap();
    let mut all = std::fs::read(s.path()).unwrap();
    all.extend(std::fs::read(s.path().with_file_name(format!("{DB_FILE}-wal"))).unwrap_or_default());
    all
}

fn holds(bytes: &[u8], needle: &str) -> bool {
    bytes.windows(needle.len()).any(|w| w == needle.as_bytes())
}

/// Wait until the reader thread of a source has finished. Panics after 20 seconds.
pub(crate) fn wait_done(s: &Arc<Store>, id: &str) -> BrainSource {
    let start = std::time::Instant::now();
    loop {
        let source = s.brain_graph().unwrap().sources.into_iter().find(|x| x.id == id).unwrap();
        if source.status != SourceStatus::Syncing {
            return source;
        }
        assert!(start.elapsed() < Duration::from_secs(20), "the reader did not finish");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn fts_matches_content(s: &Store) {
    s.lock().execute("INSERT INTO brain_fts (brain_fts, rank) VALUES ('integrity-check', 1)", []).expect("search index equals the notes");
}

#[test]
fn a_schema_1_file_moves_to_the_latest_schema_with_a_backup_and_keeps_its_data() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    let (agent, task) = {
        let v1 = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..1]).unwrap();
        assert_eq!(v1.schema_version().unwrap(), 1);
        let a = super::tests_tier::old_agent(&v1, "Pip");
        // The current code writes the parent column, so an old file is filled with plain SQL.
        let id = "44444444-4444-4444-8444-444444444444";
        v1.lock().execute("INSERT INTO tasks (id, title, detail, agent_id, labels, created_at, updated_at) VALUES (?1, 'T', '', ?2, '[]', 1, 1)", [id, a.id.as_str()]).unwrap();
        (a, id.to_owned())
    };
    let s = Store::open(dir.path(), noop.clone()).unwrap();
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    assert_eq!(s.get_agent(&agent.id).unwrap(), agent);
    assert_eq!(s.get_task(&task).unwrap().agent_id.as_deref(), Some(agent.id.as_str()));
    assert!(s.list_memory().unwrap().is_empty());
    assert!(s.brain_graph().unwrap().nodes.is_empty());
    let backup = dir.path().join(format!("{DB_FILE}.pre-v1"));
    assert_eq!(std::fs::metadata(&backup).unwrap().permissions().mode() & 0o777, 0o600);
    // The backup is a schema 1 file: it has no memory table.
    let b = rusqlite::Connection::open(&backup).unwrap();
    let tables: i64 = b.query_row("SELECT COUNT(*) FROM sqlite_master WHERE name = 'memory_items'", [], |r| r.get(0)).unwrap();
    assert_eq!(tables, 0);
    // A second open changes nothing and a v1 build (known = 1) now refuses the file.
    drop(s);
    assert!(matches!(Store::open_with(dir.path(), Arc::new(|_| {}), &MIGRATIONS[..1]), Err(Error::SchemaTooNew { found: LATEST_SCHEMA_VERSION, known: 1 })));
}

#[test]
fn memory_round_trip_and_rules() {
    let (_d, s, _) = open();
    let a = s.add_memory(NewMemoryItem { text: "  Mina answers before noon.  ".into(), kind: None, source: None }).unwrap();
    assert_eq!((a.kind, a.text.as_str(), a.source.as_str()), (MemoryKind::Fact, "Mina answers before noon.", "you told me"));
    let n = s.add_memory(NewMemoryItem { text: "Line one\nline two".into(), kind: Some(MemoryKind::Note), source: Some(" Chat: X ".into()) }).unwrap();
    assert_eq!((n.kind, n.source.as_str()), (MemoryKind::Note, "Chat: X"));
    assert!(matches!(s.add_memory(item("x", "episode")), Err(Error::Invalid { field: "kind", .. })));
    assert!(matches!(s.add_memory(item("   ", "fact")), Err(Error::Invalid { field: "text", .. })));
    assert!(matches!(s.add_memory(item(&"x".repeat(2001), "fact")), Err(Error::Invalid { field: "text", .. })));
    assert!(matches!(s.add_memory(item("a\u{7}b", "fact")), Err(Error::Invalid { field: "text", .. })));
    let edited = s.edit_memory(&a.id, " Mina answers after lunch ").unwrap();
    assert_eq!((edited.id.as_str(), edited.text.as_str(), edited.created_at), (a.id.as_str(), "Mina answers after lunch", a.created_at));
    assert!(matches!(s.edit_memory(&a.id, ""), Err(Error::Invalid { .. })));
    let missing = "00000000-0000-4000-8000-000000000000";
    assert!(matches!(s.edit_memory(missing, "x"), Err(Error::NotFound { .. })));
    assert!(matches!(s.forget_memory(missing), Err(Error::NotFound { .. })));
    assert!(matches!(s.forget_memory("nope"), Err(Error::Invalid { field: "id", .. })));
    assert_eq!(s.list_memory().unwrap().iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), [a.id.as_str(), n.id.as_str()]);
    let chat = s.keep_chat("  Menu redesign ").unwrap();
    assert_eq!((chat.kind, chat.source.as_str()), (MemoryKind::Episode, "Chat: Menu redesign"));
    assert!(chat.text.contains("Menu redesign"));
    assert_eq!(s.keep_chat("  ").unwrap().source, "Chat: Untitled chat");
    assert_eq!(s.memory_status().unwrap(), MemoryStatus { last_indexed_at: None, indexing: false, kept_chats: 2 });
    s.clear_memory(Some(MemoryKind::Episode)).unwrap();
    assert_eq!(s.list_memory().unwrap().len(), 2);
    s.forget_memory(&n.id).unwrap();
    s.clear_memory(None).unwrap();
    assert!(s.list_memory().unwrap().is_empty());
}

#[test]
fn errors_never_hold_the_text() {
    let (_d, s, _) = open();
    let secret = "zebra-secret-passphrase";
    for result in [
        s.add_memory(item(&format!("{secret}\u{7}"), "fact")).map(|_| ()),
        s.add_memory(NewMemoryItem { text: secret.into(), kind: None, source: Some(format!("{secret}\u{7}x")) }).map(|_| ()),
        s.create_note(note(&format!("{secret}\nx"), "b")).map(|_| ()),
        s.add_source(&format!("{secret}/nowhere")).map(|_| ()),
        s.search_notes(&secret.repeat(20)).map(|_| ()),
    ] {
        let message = result.unwrap_err().to_string();
        assert!(!message.contains(secret), "{message}");
    }
}

#[test]
fn forget_is_a_real_delete_in_the_file() {
    let (_d, s, _) = open();
    let keep = fact(&s, "keepable-moonstone-fact");
    let gone = fact(&s, "forgettable-quartzite-fact");
    let edited = fact(&s, "before-edit-basalt-fact");
    s.edit_memory(&edited.id, "after-edit-granite-fact").unwrap();
    s.add_suggestion("suggested-obsidian-text", "Chat: T").unwrap();
    assert!(holds(&file_bytes(&s), "forgettable-quartzite-fact"));
    s.forget_memory(&gone.id).unwrap();
    s.forget_memory(&edited.id).unwrap();
    let count: i64 = s.lock().query_row("SELECT COUNT(*) FROM memory_items WHERE id IN (?1, ?2)", [&gone.id, &edited.id], |r| r.get(0)).unwrap();
    assert_eq!(count, 0);
    let bytes = file_bytes(&s);
    for text in ["forgettable-quartzite-fact", "before-edit-basalt-fact", "after-edit-granite-fact"] {
        assert!(!holds(&bytes, text), "{text} is still in the file");
    }
    assert!(holds(&bytes, "keepable-moonstone-fact"));
    assert_eq!(s.list_memory().unwrap().iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), [keep.id.as_str()]);
}

#[test]
fn a_deleted_or_changed_note_is_gone_from_the_search_index_and_the_file() {
    let (_d, s, _) = open();
    let n = s.create_note(note("Granite counter", "Quote from the supplier: rhodonite-slab")).unwrap();
    let other = s.create_note(note("Other", "plain words")).unwrap();
    assert_eq!(s.search_notes("rhodonite").unwrap()[0].id, n.id);
    s.update_note(&n.id, note("Granite counter", "Quote changed to malachite-slab")).unwrap();
    assert!(s.search_notes("rhodonite").unwrap().is_empty());
    assert_eq!(s.search_notes("malachite").unwrap().len(), 1);
    fts_matches_content(&s);
    s.delete_note(&n.id).unwrap();
    assert!(s.search_notes("malachite").unwrap().is_empty());
    assert!(s.search_notes("granite").unwrap().is_empty());
    fts_matches_content(&s);
    let bytes = file_bytes(&s);
    for text in ["rhodonite", "malachite", "Granite counter"] {
        assert!(!holds(&bytes, text), "{text} is still in the file");
    }
    assert_eq!(s.search_notes("plain").unwrap()[0].id, other.id);
}

#[test]
fn note_search_matches_words_as_prefixes_and_is_safe_for_any_text() {
    let (_d, s, _) = open();
    let tile = s.create_note(note("Tile quotes", "Supplier A: 42 m2 of matte tile")).unwrap();
    let pay = s.create_note(note("Invoice rules", "Pay in 30 days. Tile orders need a deposit.")).unwrap();
    let ids = |q: &str| s.search_notes(q).unwrap().into_iter().map(|n| n.id).collect::<Vec<_>>();
    assert_eq!(ids("tile quo"), std::slice::from_ref(&tile.id));
    assert_eq!(ids("TILE").len(), 2);
    assert_eq!(ids("deposit tile"), std::slice::from_ref(&pay.id));
    assert_eq!(ids("ma"), std::slice::from_ref(&tile.id));
    assert!(ids("zzz").is_empty());
    assert_eq!(ids("").len(), 2);
    assert!(ids("!!! ---").is_empty());
    for hostile in ["\"", "\" OR 1", "tile AND", "tile*", "NEAR(tile", "title:tile", "-tile", "(((", "tile\u{0}"] {
        assert!(s.search_notes(hostile).is_ok(), "{hostile}");
    }
    assert!(s.search_notes(&"a".repeat(201)).is_err());
}

#[test]
fn notes_are_validated_and_ids_are_checked() {
    let (_d, s, _) = open();
    assert!(matches!(s.create_note(note("  ", "b")), Err(Error::Invalid { field: "title", .. })));
    assert!(matches!(s.create_note(note("a\nb", "b")), Err(Error::Invalid { field: "title", .. })));
    assert!(matches!(s.create_note(note(&"t".repeat(201), "b")), Err(Error::Invalid { field: "title", .. })));
    assert!(matches!(s.create_note(note("t", &"b".repeat(50_001))), Err(Error::Invalid { field: "body", .. })));
    let empty_body = s.create_note(note("  Title  ", "")).unwrap();
    assert_eq!((empty_body.title.as_str(), empty_body.body.as_str(), empty_body.kind), ("Title", "", BrainNodeKind::Note));
    let missing = "00000000-0000-4000-8000-000000000000";
    assert!(matches!(s.update_note(missing, note("t", "b")), Err(Error::NotFound { .. })));
    assert!(matches!(s.delete_note(missing), Err(Error::NotFound { .. })));
    assert!(matches!(s.update_note("x", note("t", "b")), Err(Error::Invalid { field: "id", .. })));
    // A kept fact is not a note: it cannot be edited as one.
    let f = fact(&s, "a fact");
    assert!(matches!(s.update_note(&f.id, note("t", "b")), Err(Error::NotFound { .. })));
}

#[test]
fn the_graph_has_notes_facts_and_links_and_ghosts() {
    let (_d, s, _) = open();
    let studio = s.create_note(note("Cedar studio", "See [[newsletter]] and [[Pine Dental]] and [[Newsletter]].")).unwrap();
    let news = s.create_note(note("Newsletter", "Back to [[Cedar Studio]].")).unwrap();
    let f = fact(&s, &format!("Tile quotes come from [[Cedar studio]] {}", "and more text ".repeat(10)));
    let g = s.brain_graph().unwrap();
    assert_eq!(g.nodes.iter().map(|n| (n.id.as_str(), n.kind)).collect::<Vec<_>>(), [(studio.id.as_str(), BrainNodeKind::Note), (news.id.as_str(), BrainNodeKind::Note), (f.id.as_str(), BrainNodeKind::Fact)]);
    let node = &g.nodes[2];
    assert!(node.title.starts_with("Tile quotes come from [[Cedar studio]]") && node.title.ends_with('…'));
    assert_eq!(node.body, f.text);
    let edge = |from: &str, title: &str| g.edges.iter().find(|e| e.from == from && e.target_title == title).cloned().unwrap();
    assert_eq!(edge(&studio.id, "newsletter").to.as_deref(), Some(news.id.as_str()));
    assert_eq!(edge(&studio.id, "Newsletter").to.as_deref(), Some(news.id.as_str()));
    let ghost = edge(&studio.id, "Pine Dental");
    assert_eq!((ghost.to, ghost.resolved), (None, false));
    assert_eq!(edge(&news.id, "Cedar Studio").to.as_deref(), Some(studio.id.as_str()));
    assert_eq!(edge(&f.id, "Cedar studio").to.as_deref(), Some(studio.id.as_str()));
    assert_eq!(g.edges.len(), 5);
    s.delete_note(&news.id).unwrap();
    let after = s.brain_graph().unwrap();
    assert!(after.edges.iter().filter(|e| e.target_title.eq_ignore_ascii_case("newsletter")).all(|e| !e.resolved));
    let json = serde_json::to_value(&after.nodes[0]).unwrap();
    assert_eq!(json["kind"], "note");
    assert!(json["updatedAt"].as_str().unwrap().ends_with('Z'));
}

#[test]
fn suggestions_are_decided_once_and_undo_forgets_the_fact() {
    let (_d, s, log) = open();
    let missing = "00000000-0000-4000-8000-000000000000";
    assert!(s.list_suggestions().unwrap().is_empty());
    let one = s.add_suggestion("Pine Dental is closed on Wednesdays.", "Chat: Kickoff").unwrap();
    let two = s.add_suggestion("Links open in the same tab.", "Chat: Review").unwrap();
    assert_eq!(s.list_suggestions().unwrap().iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), [two.id.as_str(), one.id.as_str()]);
    seen(&log);
    let kept = s.accept_suggestion(&one.id).unwrap();
    assert_eq!((kept.kind, kept.text.as_str(), kept.source.as_str()), (MemoryKind::Fact, "Pine Dental is closed on Wednesdays.", "Chat: Kickoff"));
    assert_eq!(s.list_suggestions().unwrap().len(), 1);
    assert!(matches!(s.accept_suggestion(&one.id), Err(Error::Conflict { code: "already_decided", .. })));
    assert!(matches!(s.deny_suggestion(&one.id), Err(Error::Conflict { code: "already_decided", .. })));
    assert_eq!(s.list_memory().unwrap().len(), 1, "a refused accept adds no fact");
    s.undo_suggestion(&one.id).unwrap();
    assert!(s.list_memory().unwrap().is_empty());
    assert_eq!(s.list_suggestions().unwrap().len(), 2);
    s.deny_suggestion(&two.id).unwrap();
    assert_eq!(s.list_suggestions().unwrap().len(), 1);
    s.undo_suggestion(&two.id).unwrap();
    s.undo_suggestion(&two.id).unwrap(); // an open suggestion stays open
    assert_eq!(s.list_suggestions().unwrap().len(), 2);
    for r in [s.accept_suggestion(missing).map(|_| ()), s.deny_suggestion(missing), s.undo_suggestion(missing)] {
        assert!(matches!(r, Err(Error::NotFound { .. })));
    }
    // Forgetting removes the accepted suggestion text too. Undo cannot reopen it.
    let again = s.accept_suggestion(&two.id).unwrap();
    s.forget_memory(&again.id).unwrap();
    assert!(matches!(s.undo_suggestion(&two.id), Err(Error::NotFound { .. })));
    assert_eq!(s.list_suggestions().unwrap().len(), 1);
}

#[test]
fn changes_are_sent_for_memory_and_brain_and_a_fact_also_moves_the_graph() {
    let (_d, s, log) = open();
    use ChangeKind::{Created, Deleted, Updated};
    use Collection::{Brain, Memory};
    let f = fact(&s, "f");
    assert_eq!(seen(&log), [(Memory, Created, true), (Brain, Updated, false)]);
    let n = s.add_memory(item("n", "note")).unwrap();
    assert_eq!(seen(&log), [(Memory, Created, true)]);
    s.edit_memory(&f.id, "f2").unwrap();
    s.edit_memory(&n.id, "n2").unwrap();
    s.forget_memory(&f.id).unwrap();
    assert_eq!(seen(&log), [(Memory, Updated, true), (Brain, Updated, false), (Memory, Updated, true), (Memory, Deleted, true), (Brain, Updated, false)]);
    let _ = s.add_memory(item(" ", "fact")); // refused
    let _ = s.forget_memory("00000000-0000-4000-8000-000000000000"); // refused
    s.clear_memory(Some(MemoryKind::Episode)).unwrap(); // nothing to clear: no notice
    assert!(seen(&log).is_empty());
    s.clear_memory(Some(MemoryKind::Note)).unwrap();
    assert_eq!(seen(&log), [(Memory, Deleted, false)]);
    fact(&s, "g");
    seen(&log);
    s.clear_memory(None).unwrap();
    assert_eq!(seen(&log), [(Memory, Deleted, false), (Brain, Updated, false)]);
    let note = s.create_note(self::note("t", "b")).unwrap();
    s.update_note(&note.id, self::note("t2", "b")).unwrap();
    s.delete_note(&note.id).unwrap();
    assert_eq!(seen(&log), [(Brain, Created, true), (Brain, Updated, true), (Brain, Deleted, true)]);
    assert_eq!(serde_json::to_value(Change { collection: Memory, id: None, kind: Deleted }).unwrap(), serde_json::json!({"collection": "memory", "kind": "deleted"}));
}

#[test]
fn sources_are_records_that_need_a_real_folder_and_start_without_consent() {
    let (_d, s, log) = open();
    let folder = tempfile::tempdir().unwrap();
    std::fs::write(folder.path().join("secret.md"), "do not read").unwrap();
    let real = std::fs::canonicalize(folder.path()).unwrap();
    let src = s.add_source(&format!("  {}  ", folder.path().display())).unwrap();
    assert_eq!(src.path, real.to_string_lossy());
    assert_eq!((src.enabled, src.include_documents, src.status, src.note_count, src.last_sync_at.clone()), (false, false, SourceStatus::Idle, 0, None));
    assert_eq!(s.brain_graph().unwrap().sources, std::slice::from_ref(&src));
    // The same folder again, by a path with `..` and by a link, is a duplicate.
    let dotted = real.join("x").join("..");
    std::fs::create_dir(real.join("x")).unwrap();
    assert!(matches!(s.add_source(&dotted.to_string_lossy()), Err(Error::Conflict { code: "source_exists", .. })));
    let link = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink(&real, link.path().join("l")).unwrap();
    assert!(matches!(s.add_source(&link.path().join("l").to_string_lossy()), Err(Error::Conflict { code: "source_exists", .. })));
    let code = |r: Result<BrainSource>| match r {
        Err(Error::Rejected { code, .. }) => code,
        other => panic!("expected a rejection, got {:?}", other.map(|s| s.path)),
    };
    assert_eq!(code(s.add_source("notes/relative")), "path_not_absolute");
    assert_eq!(code(s.add_source("~someone/notes")), "path_not_absolute");
    assert_eq!(code(s.add_source("./here")), "path_not_absolute");
    assert_eq!(code(s.add_source(&real.join("missing").to_string_lossy())), "path_not_found");
    assert_eq!(code(s.add_source(&real.join("secret.md").to_string_lossy())), "path_not_a_folder");
    assert!(matches!(s.add_source("  "), Err(Error::Invalid { field: "path", .. })));
    assert!(matches!(s.add_source("/tmp/a\nb"), Err(Error::Invalid { field: "path", .. })));
    assert!(matches!(s.add_source(&format!("/{}", "a".repeat(1100))), Err(Error::Invalid { field: "path", .. })));
    assert_eq!(s.brain_graph().unwrap().sources.len(), 1, "a refused path adds no row");
    seen(&log);
    let docs = s.update_source(&src.id, SourcePatch { enabled: None, include_documents: Some(true) }).unwrap();
    assert_eq!((docs.enabled, docs.include_documents), (false, true));
    assert!(matches!(s.sync_source(&src.id), Err(Error::Conflict { code: "source_disabled", .. })), "a disabled source is not read");
    let on = s.update_source(&src.id, SourcePatch { enabled: Some(true), include_documents: None }).unwrap();
    assert_eq!((on.enabled, on.include_documents), (true, true));
    assert_eq!(wait_done(&s, &src.id).status, SourceStatus::Synced);
    // The folder goes away and comes back. A sync of a gone folder says `missing` at once.
    std::fs::remove_dir_all(&real).unwrap();
    let gone = s.sync_source(&src.id).unwrap();
    assert_eq!((gone.status, gone.error_code.as_deref()), (SourceStatus::Missing, Some("path_not_found")));
    std::fs::create_dir(&real).unwrap();
    s.sync_source(&src.id).unwrap();
    let back = wait_done(&s, &src.id);
    assert_eq!((back.status, back.error_code, back.note_count), (SourceStatus::Synced, None, 0));
    s.remove_source(&src.id).unwrap();
    assert!(s.brain_graph().unwrap().sources.is_empty());
    let missing = "00000000-0000-4000-8000-000000000000";
    assert!(matches!(s.remove_source(missing), Err(Error::NotFound { .. })));
    assert!(matches!(s.sync_source(missing), Err(Error::NotFound { .. })));
    assert!(matches!(s.update_source(missing, SourcePatch::default()), Err(Error::NotFound { .. })));
    assert!(seen(&log).iter().all(|(c, _, _)| matches!(c, Collection::Brain | Collection::Memory)));
    let json = serde_json::to_value(&src).unwrap();
    assert_eq!(json["status"], "idle");
    assert_eq!(json["lastSyncAt"], serde_json::Value::Null);
}

#[test]
fn data_survives_a_reopen_and_the_search_index_with_it() {
    let dir = tempfile::tempdir().unwrap();
    let id = {
        let s = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
        fact(&s, "kept over a restart");
        s.create_note(note("Persistent", "searchable after reopen")).unwrap().id
    };
    let s = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
    assert_eq!(s.list_memory().unwrap()[0].text, "kept over a restart");
    assert_eq!(s.search_notes("reopen").unwrap()[0].id, id);
    fts_matches_content(&s);
}

#[test]
fn denied_suggestion_texts_lists_only_the_denied_ones() {
    let (_dir, s, _log) = open();
    let open_one = s.add_suggestion("Open text.", "Chat: A").unwrap();
    let denied = s.add_suggestion("Denied text.", "Chat: B").unwrap();
    let accepted = s.add_suggestion("Accepted text.", "Chat: C").unwrap();
    s.deny_suggestion(&denied.id).unwrap();
    s.accept_suggestion(&accepted.id).unwrap();
    assert_eq!(s.denied_suggestion_texts().unwrap(), vec!["Denied text.".to_owned()]);
    assert_eq!(s.list_suggestions().unwrap().iter().map(|x| x.id.clone()).collect::<Vec<_>>(), vec![open_one.id]);
}

/// Give each node a neural vector, as the proxy does after an embedding run.
pub(crate) fn embed(s: &Store, ids: &[&str]) {
    let items = ids.iter().map(|id| RagEmbeddingInput { node_id: (*id).to_owned(), model: "m".to_owned(), vector: vec![0.5, 0.5], token_count: 3 }).collect();
    assert_eq!(s.upsert_rag_embeddings(RagEmbedBatch { items }).unwrap(), ids.len());
}

/// The node ids that still have a neural vector, sorted.
pub(crate) fn embedded(s: &Store) -> Vec<String> {
    let conn = s.lock();
    let mut stmt = conn.prepare("SELECT node_id FROM rag_embeddings ORDER BY node_id").unwrap();
    stmt.query_map([], |r| r.get(0)).unwrap().collect::<rusqlite::Result<_>>().unwrap()
}

fn sorted(mut ids: Vec<String>) -> Vec<String> {
    ids.sort();
    ids
}

#[test]
fn forgetting_a_memory_item_deletes_its_vector_and_keeps_the_others() {
    let (_dir, s, _log) = open();
    let (gone, kept) = (fact(&s, "forget me"), fact(&s, "keep me"));
    let n = s.create_note(note("Kept note", "body")).unwrap();
    embed(&s, &[&gone.id, &kept.id, &n.id]);
    s.forget_memory(&gone.id).unwrap();
    assert_eq!(embedded(&s), sorted(vec![kept.id, n.id]));
}

#[test]
fn clearing_memory_deletes_the_vectors_of_that_kind_only() {
    let (_dir, s, _log) = open();
    let f = fact(&s, "a fact");
    let e = s.add_memory(item("a memory note", "note")).unwrap();
    let n = s.create_note(note("Kept note", "body")).unwrap();
    embed(&s, &[&f.id, &e.id, &n.id]);
    s.clear_memory(Some(MemoryKind::Fact)).unwrap();
    assert_eq!(embedded(&s), sorted(vec![e.id, n.id.clone()]));
    s.clear_memory(None).unwrap();
    assert_eq!(embedded(&s), vec![n.id]);
}

#[test]
fn undoing_an_accepted_suggestion_deletes_the_vector_of_its_fact() {
    let (_dir, s, _log) = open();
    let sug = s.add_suggestion("Accepted then undone.", "Chat: A").unwrap();
    let accepted = s.accept_suggestion(&sug.id).unwrap();
    let kept = fact(&s, "keep me");
    embed(&s, &[&accepted.id, &kept.id]);
    s.undo_suggestion(&sug.id).unwrap();
    assert_eq!(embedded(&s), vec![kept.id]);
}

#[test]
fn deleting_a_note_deletes_its_vector_and_keeps_the_others() {
    let (_dir, s, _log) = open();
    let (gone, kept) = (s.create_note(note("Gone", "x")).unwrap(), s.create_note(note("Kept", "y")).unwrap());
    let f = fact(&s, "keep me");
    embed(&s, &[&gone.id, &kept.id, &f.id]);
    s.delete_note(&gone.id).unwrap();
    assert_eq!(embedded(&s), sorted(vec![kept.id, f.id]));
}
