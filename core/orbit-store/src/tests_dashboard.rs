//! Schema 6 (ADR-028): migration from a schema 5 file, reply drafts, and the Home dashboard.
use super::*;
use crate::time::now_ms;
use serde_json::json;
use std::sync::Mutex as StdMutex;
use tempfile::TempDir;

type Log = Arc<StdMutex<Vec<Change>>>;

const OFF: Capabilities = Capabilities { runner: false, usage: false };
const ON: Capabilities = Capabilities { runner: true, usage: true };

fn open() -> (TempDir, Store, Log) {
    let dir = tempfile::tempdir().unwrap();
    let log: Log = Arc::default();
    let sink = log.clone();
    let store = Store::open(dir.path(), Arc::new(move |c| sink.lock().unwrap().push(c))).unwrap();
    (dir, store, log)
}

fn seen(log: &Log) -> Vec<(Collection, ChangeKind, bool)> {
    log.lock().unwrap().drain(..).map(|c| (c.collection, c.kind, c.id.is_some())).collect()
}

fn draft_input(from: Option<&str>, message: &str, text: &str) -> NewReplyDraft {
    serde_json::from_value(json!({"channel": "Telegram", "from": from, "message": message, "text": text})).unwrap()
}

fn draft(s: &Store, from: &str) -> ReplyDraft {
    s.create_reply_draft(draft_input(Some(from), "Can you move Friday?", "Friday works.")).unwrap()
}

fn set_task_state(s: &Store, title: &str, state: &str, updated_at: Option<i64>) -> String {
    let t = s.create_task(serde_json::from_value(json!({"title": title})).unwrap()).unwrap();
    s.lock().execute("UPDATE tasks SET state = ?2, updated_at = COALESCE(?3, updated_at) WHERE id = ?1", rusqlite::params![t.id, state, updated_at]).unwrap();
    t.id
}

fn file_bytes(s: &Store) -> Vec<u8> {
    s.lock().query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(())).unwrap();
    let mut all = std::fs::read(s.path()).unwrap();
    all.extend(std::fs::read(s.path().with_file_name(format!("{DB_FILE}-wal"))).unwrap_or_default());
    all
}

fn holds(bytes: &[u8], needle: &str) -> bool {
    bytes.windows(needle.len()).any(|w| w == needle.as_bytes())
}

#[test]
fn a_schema_5_file_moves_to_schema_6_with_a_backup_and_keeps_its_data() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    let a = {
        let v5 = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..5]).unwrap();
        assert_eq!(v5.schema_version().unwrap(), 5);
        super::tests_tier::old_agent(&v5, "Pip")
    };
    let s = Store::open(dir.path(), noop.clone()).unwrap();
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    assert_eq!(s.get_agent(&a.id).unwrap(), a);
    assert!(s.list_reply_drafts().unwrap().is_empty());
    let backup = dir.path().join(format!("{DB_FILE}.pre-v5"));
    assert_eq!(std::fs::metadata(&backup).unwrap().permissions().mode() & 0o777, 0o600);
    let b = rusqlite::Connection::open(&backup).unwrap();
    let has = |name: &str| b.query_row("SELECT COUNT(*) FROM sqlite_master WHERE name = ?1", [name], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!((has("reply_drafts"), has("dashboard_dismissals"), has("agents")), (0, 0, 1), "the backup is a schema 5 file");
    drop(s);
    assert!(matches!(Store::open_with(dir.path(), noop, &MIGRATIONS[..5]), Err(Error::SchemaTooNew { found: LATEST_SCHEMA_VERSION, known: 5 })));
}

// ---- reply drafts ----

#[test]
fn a_draft_waits_then_is_inserted_or_dismissed_once() {
    let (_dir, s, log) = open();
    let d = draft(&s, "Mira");
    assert_eq!((d.state, d.from.as_deref(), d.channel.as_str(), d.decided_at), (ReplyState::Proposed, Some("Mira"), "Telegram", None));
    assert_eq!(s.list_reply_drafts().unwrap(), vec![d.clone()]);
    let edited = s.edit_reply_draft(&d.id, "  Friday works for me.  ").unwrap();
    assert_eq!(edited.text, "Friday works for me.", "the text is trimmed");
    let inserted = s.insert_reply_draft(&d.id).unwrap();
    assert_eq!((inserted.state, inserted.text.as_str()), (ReplyState::Inserted, "Friday works for me."), "insert gives the text back");
    assert!(inserted.decided_at.is_some());
    for result in [s.insert_reply_draft(&d.id), s.dismiss_reply_draft(&d.id), s.edit_reply_draft(&d.id, "late")] {
        assert!(matches!(result, Err(Error::Conflict { code: "already_decided", .. })));
    }
    let other = draft(&s, "Dev");
    assert_eq!(s.dismiss_reply_draft(&other.id).unwrap().state, ReplyState::Dismissed);
    assert!(matches!(s.insert_reply_draft(&other.id), Err(Error::Conflict { code: "already_decided", .. })));
    assert!(matches!(s.insert_reply_draft("00000000-0000-4000-8000-000000000000"), Err(Error::NotFound { .. })));
    assert!(matches!(s.insert_reply_draft("nope"), Err(Error::Invalid { field: "id", .. })));
    let kinds: Vec<_> = seen(&log).into_iter().filter(|c| c.0 == Collection::Replies).map(|c| c.1).collect();
    assert_eq!(kinds, [ChangeKind::Created, ChangeKind::Updated, ChangeKind::Updated, ChangeKind::Created, ChangeKind::Updated]);
}

#[test]
fn draft_input_is_checked_and_an_error_never_repeats_the_text() {
    let (_dir, s, _log) = open();
    let secret = "my-secret-message-text-9f3a";
    let cases = [
        (draft_input(Some("x"), secret, " "), "text"),
        (draft_input(Some("x"), " ", "ok"), "message"),
        (draft_input(Some("x"), &secret.repeat(100), "ok"), "message"),
        (draft_input(Some("x"), secret, &"y".repeat(DRAFT_MAX + 1)), "text"),
        (NewReplyDraft { channel: " ".into(), from: None, message: secret.into(), text: "ok".into(), source_ref: None }, "channel"),
        (draft_input(Some("a\u{7}b"), secret, "ok"), "from"),
    ];
    for (input, field) in cases {
        match s.create_reply_draft(input).unwrap_err() {
            err @ Error::Invalid { .. } => {
                let Error::Invalid { field: got, .. } = &err else { unreachable!() };
                assert_eq!(*got, field);
                assert!(!err.to_string().contains(secret), "{err}");
            }
            other => panic!("expected Invalid, got {other:?}"),
        }
    }
    assert!(s.list_reply_drafts().unwrap().is_empty());
    assert_eq!(s.create_reply_draft(draft_input(Some("  "), "m", "t")).unwrap().from, None, "an empty sender is no sender");
}

#[test]
fn the_store_holds_at_most_500_drafts() {
    let (_dir, s, _log) = open();
    {
        let mut conn = s.lock();
        let tx = conn.transaction().unwrap();
        for i in 0..MAX_REPLY_DRAFTS {
            tx.execute("INSERT INTO reply_drafts (id, channel, message, draft, created_at) VALUES (?1, 'c', 'm', 't', 1)", [format!("{i:036}")]).unwrap();
        }
        tx.commit().unwrap();
    }
    assert!(matches!(s.create_reply_draft(draft_input(None, "m", "t")), Err(Error::Conflict { code: "limit_reached", .. })));
}

#[test]
fn clear_is_a_hard_delete_and_decided_keeps_the_waiting_drafts() {
    let (dir, s, log) = open();
    let (waiting, inserted, dismissed) = (
        s.create_reply_draft(draft_input(Some("Wait"), "msg-waiting-77a", "txt-waiting-77a")).unwrap(),
        s.create_reply_draft(draft_input(Some("Ins"), "msg-inserted-77b", "txt-inserted-77b")).unwrap(),
        s.create_reply_draft(draft_input(Some("Dis"), "msg-dismissed-77c", "txt-dismissed-77c")).unwrap(),
    );
    s.insert_reply_draft(&inserted.id).unwrap();
    s.dismiss_reply_draft(&dismissed.id).unwrap();
    let bytes = file_bytes(&s);
    for needle in ["txt-waiting-77a", "txt-inserted-77b", "txt-dismissed-77c", "msg-dismissed-77c"] {
        assert!(holds(&bytes, needle), "{needle} is stored before the clear");
    }
    seen(&log);
    assert_eq!(s.clear_reply_drafts(ReplyScope::Decided).unwrap(), 2);
    assert_eq!(s.list_reply_drafts().unwrap(), vec![waiting.clone()]);
    assert_eq!(seen(&log), [(Collection::Replies, ChangeKind::Deleted, false)]);
    let bytes = file_bytes(&s);
    for needle in ["txt-inserted-77b", "txt-dismissed-77c", "msg-inserted-77b", "msg-dismissed-77c"] {
        assert!(!holds(&bytes, needle), "{needle} is gone from the file and the log");
    }
    assert!(holds(&bytes, "txt-waiting-77a"), "a waiting draft stays");
    assert_eq!(s.clear_reply_drafts(ReplyScope::Decided).unwrap(), 0);
    assert!(seen(&log).is_empty(), "nothing deleted, no notice");
    assert_eq!(s.clear_reply_drafts(ReplyScope::All).unwrap(), 1);
    assert!(!holds(&file_bytes(&s), "txt-waiting-77a"));
    drop(s);
    // A file copy of the data folder (what a backup tool sees) holds none of the text.
    let all = std::fs::read(dir.path().join(DB_FILE)).unwrap();
    assert!(!holds(&all, "txt-waiting-77a"));
}

// ---- the dashboard ----

#[test]
fn an_empty_store_has_zero_counts_and_a_plain_brief() {
    let (_dir, s, _log) = open();
    let c = s.dashboard_counts().unwrap();
    assert_eq!(serde_json::to_value(&c).unwrap(), json!({
        "agents": 0,
        "tasks": {"queued": 0, "running": 0, "needsYou": 0, "held": 0, "done": 0, "failed": 0, "doneToday": 0, "failedWeek": 0},
        "plansWaiting": 0, "repliesWaiting": 0, "needsYou": 0,
        "automations": {"workflows": 0, "workflowsOn": 0, "routines": 0, "routinesActive": 0},
        "memory": {"facts": 0, "episodes": 0, "notes": 0, "suggestionsOpen": 0}
    }));
    assert!(s.dashboard_needs_you().unwrap().is_empty());
    assert!(s.dashboard_notices(OFF).unwrap().is_empty(), "no notice without a condition: no demo notice");
    let brief = s.dashboard_brief(OFF).unwrap();
    assert_eq!(
        brief.lines,
        [
            "Nothing needs you now.",
            "Tasks: 0 queued, 0 running, 0 done in the last 24 hours.",
            "Automations: 0 flows (0 on), 0 routines (0 active).",
            "Memory: 0 facts, 0 notes, 0 kept chats.",
            "Usage: not connected yet."
        ]
    );
}

#[test]
fn counts_follow_the_data() {
    let (_dir, s, _log) = open();
    s.create_agent(serde_json::from_value(json!({"name": "Pip", "role": "T"})).unwrap()).unwrap();
    let now = now_ms();
    set_task_state(&s, "q1", "queued", None);
    set_task_state(&s, "q2", "queued", None);
    set_task_state(&s, "r", "running", None);
    set_task_state(&s, "n", "needs-you", None);
    set_task_state(&s, "h", "held", None);
    set_task_state(&s, "d-new", "done", None);
    set_task_state(&s, "d-old", "done", Some(now - 2 * 86_400_000));
    set_task_state(&s, "f-new", "failed", None);
    set_task_state(&s, "f-old", "failed", Some(now - 9 * 86_400_000));
    draft(&s, "Mira");
    let w = s.create_workflow(serde_json::from_value(json!({"name": "W", "trigger": {"kind": "manual"}})).unwrap()).unwrap();
    s.create_workflow(serde_json::from_value(json!({"name": "W2", "trigger": {"kind": "manual"}})).unwrap()).unwrap();
    s.update_workflow(&w.id, serde_json::from_value(json!({"enabled": false})).unwrap()).unwrap();
    s.create_routine(serde_json::from_value(json!({"name": "R", "schedule": "Daily", "prompt": "p"})).unwrap()).unwrap();
    let paused = s.create_routine(serde_json::from_value(json!({"name": "R2", "schedule": "Daily", "prompt": "p"})).unwrap()).unwrap();
    s.update_routine(&paused.id, serde_json::from_value(json!({"paused": true})).unwrap()).unwrap();
    s.add_memory(serde_json::from_value(json!({"text": "a fact"})).unwrap()).unwrap();
    s.add_memory(serde_json::from_value(json!({"text": "a note", "kind": "note"})).unwrap()).unwrap();
    s.keep_chat("Chat").unwrap();
    s.add_suggestion("maybe", "x").unwrap();
    let c = s.dashboard_counts().unwrap();
    assert_eq!(c.agents, 1);
    assert_eq!(c.tasks, TaskCounts { queued: 2, running: 1, needs_you: 1, held: 1, done: 2, failed: 2, done_today: 1, failed_week: 1 });
    assert_eq!((c.plans_waiting, c.replies_waiting), (0, 1));
    assert_eq!(c.needs_you, 1 + 2 + 1, "needs-you tasks, failed tasks and drafts");
    assert_eq!(c.automations, AutomationCounts { workflows: 2, workflows_on: 1, routines: 2, routines_active: 1 });
    assert_eq!(c.memory, MemoryCounts { facts: 1, episodes: 1, notes: 1, suggestions_open: 1 });
    // The counts are the same numbers that the lists show.
    assert_eq!(c.tasks.queued as usize, s.list_tasks().unwrap().iter().filter(|t| t.state == TaskState::Queued).count());
    assert_eq!(c.memory.facts as usize, s.list_memory().unwrap().iter().filter(|m| m.kind == MemoryKind::Fact).count());
}

#[test]
fn chat_tasks_stay_on_the_board_without_crowding_out_reviews() {
    let (_dir, s, _log) = open();
    let review = set_task_state(&s, "Review", "needs-you", Some(1));
    for state in ["needs-you", "failed", "held"].into_iter().cycle().take(3 * NEEDS_YOU_LIMIT) {
        let id = set_task_state(&s, "Chat", state, None);
        s.lock().execute(r#"UPDATE tasks SET labels = '["other","from-chat"]' WHERE id = ?1"#, [&id]).unwrap();
    }
    let counts = s.dashboard_counts().unwrap();
    assert_eq!(counts.tasks.failed as usize, NEEDS_YOU_LIMIT);
    assert_eq!(counts.needs_you, 1);
    assert!(s.dashboard_notices(ON).unwrap().is_empty());
    let rows = s.dashboard_needs_you().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, review);
}

#[test]
fn needs_you_lists_real_rows_newest_first_with_an_age_and_a_limit() {
    let (_dir, s, _log) = open();
    let now = now_ms();
    let approval = set_task_state(&s, "Send the newsletter", "needs-you", Some(now - 12 * 60_000));
    let failed = set_task_state(&s, "Tile prices watch", "failed", Some(now - 3 * 3_600_000));
    let reply = draft(&s, "Mira");
    s.create_reply_draft(draft_input(None, "m", "t")).unwrap();
    let items = s.dashboard_needs_you().unwrap();
    assert_eq!(items.len(), 4);
    let by_id = |id: &str| items.iter().find(|i| i.id == id).unwrap();
    assert_eq!((by_id(&approval).kind, by_id(&approval).title.as_str(), by_id(&approval).age_label.as_str()), (NeedsKind::Approval, "Send the newsletter", "12 min"));
    assert_eq!((by_id(&failed).kind, by_id(&failed).age_label.as_str()), (NeedsKind::Failed, "3 h"));
    assert_eq!((by_id(&reply.id).kind, by_id(&reply.id).title.as_str()), (NeedsKind::Reply, "Reply to Mira"));
    assert!(items.iter().any(|i| i.title == "Reply on Telegram"));
    assert!(items.windows(2).all(|w| w[0].at >= w[1].at), "newest first");
    // The count stays true when the list is cut.
    for i in 0..(NEEDS_YOU_LIMIT + 5) {
        set_task_state(&s, &format!("t{i}"), "needs-you", None);
    }
    assert_eq!(s.dashboard_needs_you().unwrap().len(), NEEDS_YOU_LIMIT);
    assert_eq!(s.dashboard_counts().unwrap().needs_you as usize, 4 + NEEDS_YOU_LIMIT + 5, "every row counts, also the ones that the list cuts");
}

#[test]
fn age_labels_have_four_forms() {
    assert_eq!(age_label(100_000, 100_000), "now");
    assert_eq!(age_label(100_000, 100_000 + 5_000), "now", "a time in the future is now");
    assert_eq!(age_label(10 * 60_000, 0), "10 min");
    assert_eq!(age_label(59 * 60_000 + 59_000, 0), "59 min");
    assert_eq!(age_label(60 * 60_000, 0), "1 h");
    assert_eq!(age_label(23 * 3_600_000 + 59 * 60_000, 0), "23 h");
    assert_eq!(age_label(86_400_000, 0), "1 d");
    assert_eq!(age_label(3 * 86_400_000 + 5, 0), "3 d");
}

#[test]
fn the_brief_uses_fixed_templates_and_claims_only_what_the_counts_say() {
    let (_dir, s, _log) = open();
    set_task_state(&s, "n", "needs-you", None);
    set_task_state(&s, "q", "queued", None);
    s.create_workflow(serde_json::from_value(json!({"name": "W", "trigger": {"kind": "manual"}})).unwrap()).unwrap();
    s.add_memory(serde_json::from_value(json!({"text": "f"})).unwrap()).unwrap();
    let off = s.dashboard_brief(OFF).unwrap();
    assert_eq!(
        off.lines,
        [
            "1 item needs you.",
            "Tasks: 1 queued, 0 running, 0 done in the last 24 hours.",
            "Automations: 1 flow (1 on), 0 routines (0 active).",
            "The scheduler does not run yet. Nothing starts your automations.",
            "Memory: 1 fact, 0 notes, 0 kept chats.",
            "Usage: not connected yet."
        ]
    );
    assert!(off.generated_at > 0);
    // With a runner and usage the two "not yet" lines disappear. The brief says nothing about them.
    let on = s.dashboard_brief(ON).unwrap().lines;
    assert!(on.iter().all(|l| !l.contains("scheduler") && !l.contains("Usage")), "{on:?}");
    assert_eq!(brief_lines(&s.dashboard_counts().unwrap(), ON), on);
    // No line is long and every line ends with a period.
    assert!(off.lines.iter().all(|l| l.ends_with('.') && l.len() < 90));
}

#[test]
fn notices_come_from_real_conditions_only() {
    let (_dir, s, _log) = open();
    // No automation is on: the missing scheduler is not worth a notice.
    assert!(s.dashboard_notices(OFF).unwrap().is_empty());
    let w = s.create_workflow(serde_json::from_value(json!({"name": "W", "trigger": {"kind": "manual"}})).unwrap()).unwrap();
    let ids = |caps| s.dashboard_notices(caps).unwrap().into_iter().map(|n| n.id).collect::<Vec<_>>();
    assert_eq!(ids(OFF), ["runner-off"]);
    assert!(ids(ON).is_empty(), "with a runner there is nothing to say");
    s.update_workflow(&w.id, serde_json::from_value(json!({"enabled": false})).unwrap()).unwrap();
    assert!(ids(OFF).is_empty(), "everything is off: no notice");
    set_task_state(&s, "f", "failed", None);
    assert_eq!(ids(OFF), ["tasks-failed:1"]);
    let notices = s.dashboard_notices(OFF).unwrap();
    assert_eq!(notices[0].text, "1 task failed.");
    assert!(notices.iter().all(|n| !n.dismissed && !n.suggested_fix.is_empty() && !n.numbers.is_empty()));
}

#[test]
fn an_unreadable_memory_folder_is_a_notice_with_its_code() {
    let (_dir, s, _log) = open();
    let folder = tempfile::tempdir().unwrap();
    let source = s.add_source(&std::fs::canonicalize(folder.path()).unwrap().to_string_lossy()).unwrap();
    let set = |status: &str, code: Option<&str>, enabled: i64| {
        s.lock().execute("UPDATE brain_sources SET status = ?2, error_code = ?3, enabled = ?4 WHERE id = ?1", rusqlite::params![source.id, status, code, enabled]).unwrap();
    };
    set("failed", Some("path_not_accessible"), 0);
    assert!(s.dashboard_notices(OFF).unwrap().is_empty(), "a folder that is off is not a problem");
    set("failed", Some("path_not_accessible"), 1);
    let n = s.dashboard_notices(OFF).unwrap();
    assert_eq!(n.len(), 1);
    assert_eq!(n[0].id, format!("source:{}:failed:path_not_accessible", source.id));
    assert!(n[0].text.starts_with("Memory folder ") && n[0].text.ends_with("is unreadable (path_not_accessible)."), "{}", n[0].text);
    set("missing", None, 1);
    assert!(s.dashboard_notices(OFF).unwrap()[0].text.ends_with("is missing."));
    set("synced", None, 1);
    assert!(s.dashboard_notices(OFF).unwrap().is_empty(), "the notice goes when the folder is fine");
}

#[test]
fn a_dismissed_notice_stays_quiet_until_the_condition_changes_or_goes_away() {
    let (dir, s, log) = open();
    let f1 = set_task_state(&s, "f1", "failed", None);
    assert!(matches!(s.dismiss_dashboard_notice("nope", OFF), Err(Error::NotFound { what: "notice" })), "an id that is no notice is refused");
    seen(&log);
    s.dismiss_dashboard_notice("tasks-failed:1", OFF).unwrap();
    assert_eq!(seen(&log), [(Collection::Dashboard, ChangeKind::Updated, true)]);
    assert!(s.dashboard_notices(OFF).unwrap().is_empty());
    s.dismiss_dashboard_notice("tasks-failed:1", OFF).unwrap(); // twice is fine
    // Another failure is another condition: it shows.
    let f2 = set_task_state(&s, "f2", "failed", None);
    assert_eq!(s.dashboard_notices(OFF).unwrap()[0].id, "tasks-failed:2");
    drop(s);
    // The dismissal is in the file: a new process sees it too. (The read above forgot `tasks-failed:1`, so look at the file.)
    let s = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
    s.lock().execute("UPDATE tasks SET state = 'done' WHERE id = ?1", [&f2]).unwrap();
    s.lock().execute("INSERT OR IGNORE INTO dashboard_dismissals (notice_id, dismissed_at) VALUES ('tasks-failed:1', 1)", []).unwrap();
    assert!(s.dashboard_notices(OFF).unwrap().is_empty(), "one failed task again, dismissed before: quiet");
    // The condition goes away. The next read forgets the key. A failure that comes back shows again.
    s.lock().execute("UPDATE tasks SET state = 'done' WHERE id = ?1", [&f1]).unwrap();
    assert!(s.dashboard_notices(OFF).unwrap().is_empty());
    let kept: i64 = s.lock().query_row("SELECT COUNT(*) FROM dashboard_dismissals", [], |r| r.get(0)).unwrap();
    assert_eq!(kept, 0, "no condition, no key");
    set_task_state(&s, "f3", "failed", None);
    assert_eq!(s.dashboard_notices(OFF).unwrap()[0].id, "tasks-failed:1", "the same count, a new occurrence");
}

#[test]
fn insert_changes_only_the_state_and_the_time() {
    let (_dir, s, _log) = open();
    let d = s.create_reply_draft(draft_input(Some("Mira"), "the message", "the draft")).unwrap();
    let after = s.insert_reply_draft(&d.id).unwrap();
    assert_eq!((&after.id, &after.channel, &after.from, &after.message, &after.text, after.created_at), (&d.id, &d.channel, &d.from, &d.message, &d.text, d.created_at));
    assert_eq!((after.state, after.decided_at.is_some()), (ReplyState::Inserted, true));
    assert_eq!(s.list_reply_drafts().unwrap(), vec![after], "nothing else was made or deleted");
}
