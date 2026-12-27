//! Schema 19 (ADR-102): a reply draft can name its source message. One channel and one `source_ref` give one draft.
use super::*;
use serde_json::json;
use tempfile::TempDir;

fn open() -> (TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
    (dir, store)
}

fn input(channel: &str, source_ref: Option<&str>, text: &str) -> NewReplyDraft {
    serde_json::from_value(json!({"channel": channel, "message": "Can you move Friday?", "text": text, "sourceRef": source_ref})).unwrap()
}

#[test]
fn a_schema_18_file_with_drafts_moves_to_schema_19_and_keeps_them() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    let old_id = {
        let v18 = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..18]).unwrap();
        assert_eq!(v18.schema_version().unwrap(), 18);
        let conn = v18.lock();
        conn.execute("INSERT INTO reply_drafts (id, channel, message, draft, created_at) VALUES (?1, 'Telegram', 'old message', 'old draft', 1)", [format!("{:036}", 1)]).unwrap();
        format!("{:036}", 1)
    };
    let s = Store::open(dir.path(), noop.clone()).unwrap();
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    let old = s.list_reply_drafts().unwrap();
    assert_eq!((old.len(), old[0].id.as_str(), old[0].text.as_str()), (1, old_id.as_str(), "old draft"));
    // Drafts without a source_ref are not limited by the unique index.
    s.save_reply_draft(input("Telegram", None, "a")).unwrap();
    s.save_reply_draft(input("Telegram", None, "b")).unwrap();
    assert!(matches!(s.save_reply_draft(input("Telegram", Some("m1"), "c")).unwrap(), SavedDraft::Created(_)));
    assert!(dir.path().join(format!("{DB_FILE}.pre-v18")).exists());
    drop(s);
    assert!(matches!(Store::open_with(dir.path(), noop, &MIGRATIONS[..18]), Err(Error::SchemaTooNew { found: LATEST_SCHEMA_VERSION, known: 18 })));
}

#[test]
fn the_same_channel_and_source_ref_give_one_draft_and_a_dismissed_one_stays_dismissed() {
    let (_dir, s) = open();
    let SavedDraft::Created(first) = s.save_reply_draft(input("gmail", Some("msg-1"), "First text")).unwrap() else { panic!("created") };
    let SavedDraft::Known(again) = s.save_reply_draft(input("gmail", Some("msg-1"), "Other text")).unwrap() else { panic!("known") };
    assert_eq!((again.id.as_str(), again.text.as_str()), (first.id.as_str(), "First text"), "the old row is untouched");
    s.dismiss_reply_draft(&first.id).unwrap();
    let SavedDraft::Known(gone) = s.save_reply_draft(input("gmail", Some("msg-1"), "Third")).unwrap() else { panic!("known") };
    assert_eq!(gone.state, ReplyState::Dismissed);
    assert_eq!(s.list_reply_drafts().unwrap().len(), 1, "a dismissed draft does not come back");
    // Another channel or another source_ref is a new draft.
    assert!(matches!(s.save_reply_draft(input("telegram", Some("msg-1"), "x")).unwrap(), SavedDraft::Created(_)));
    assert!(matches!(s.save_reply_draft(input("gmail", Some("msg-2"), "x")).unwrap(), SavedDraft::Created(_)));
}

#[test]
fn the_database_refuses_a_second_row_for_one_source_message() {
    let (_dir, s) = open();
    s.save_reply_draft(input("gmail", Some("m"), "a")).unwrap();
    let conn = s.lock();
    let second = conn.execute("INSERT INTO reply_drafts (id, channel, message, draft, created_at, source_ref) VALUES (?1, 'gmail', 'm', 't', 1, 'm')", [format!("{:036}", 7)]);
    assert!(second.is_err(), "the unique index holds");
}

#[test]
fn a_known_draft_is_found_when_the_store_is_full_and_a_new_one_is_not_saved() {
    let (_dir, s) = open();
    s.save_reply_draft(input("gmail", Some("keep"), "a")).unwrap();
    {
        let mut conn = s.lock();
        let tx = conn.transaction().unwrap();
        for i in 0..MAX_REPLY_DRAFTS - 1 {
            tx.execute("INSERT INTO reply_drafts (id, channel, message, draft, created_at) VALUES (?1, 'c', 'm', 't', 1)", [format!("{i:036}")]).unwrap();
        }
        tx.commit().unwrap();
    }
    assert!(matches!(s.save_reply_draft(input("gmail", Some("keep"), "a")).unwrap(), SavedDraft::Known(_)));
    assert!(matches!(s.save_reply_draft(input("gmail", Some("new"), "a")), Err(Error::Conflict { code: "limit_reached", .. })));
}

#[test]
fn limits_and_helpers() {
    let (_dir, s) = open();
    for (bad, field) in [
        (input(&"c".repeat(CHANNEL_MAX + 1), None, "t"), "channel"),
        (input("gmail", Some(&"r".repeat(SOURCE_REF_MAX + 1)), "t"), "sourceRef"),
        (input("gmail", None, &"t".repeat(DRAFT_MAX + 1)), "text"),
    ] {
        assert!(matches!(s.save_reply_draft(bad), Err(Error::Invalid { field: got, .. }) if got == field), "{field}");
    }
    assert!(s.save_reply_draft(input(&"c".repeat(CHANNEL_MAX), None, &"t".repeat(DRAFT_MAX))).is_ok());
    // A blank source_ref is no source_ref.
    assert!(matches!(s.save_reply_draft(input("gmail", Some("  "), "a")).unwrap(), SavedDraft::Created(_)));
    assert!(matches!(s.save_reply_draft(input("gmail", Some("  "), "b")).unwrap(), SavedDraft::Created(_)));
    // excerpt cuts to 1000 characters, never inside a character.
    let long = "é".repeat(MESSAGE_EXCERPT_MAX + 50);
    assert_eq!(excerpt(&format!("  {long} ")).chars().count(), MESSAGE_EXCERPT_MAX);
    assert_eq!(excerpt(" short "), "short");
    assert_eq!(strip_controls("a\u{7}b\nc\td\u{1b}"), "abcd");
}
