//! ADR-164: the preferences file. Every folder here is a temp folder.
use super::*;
use std::{collections::BTreeMap, fs, os::unix::fs::PermissionsExt, sync::Mutex as StdMutex};

type Log = Arc<StdMutex<Vec<Change>>>;

fn open() -> (tempfile::TempDir, Store, Log) {
    let dir = tempfile::tempdir().unwrap();
    let log: Log = Arc::default();
    let sink = log.clone();
    let s = Store::open(dir.path(), Arc::new(move |c| sink.lock().unwrap().push(c))).unwrap();
    (dir, s, log)
}

fn patch(pairs: &[(&str, Option<&str>)]) -> BTreeMap<String, Option<String>> {
    pairs.iter().map(|(k, v)| ((*k).to_owned(), v.map(str::to_owned))).collect()
}

fn file(dir: &tempfile::TempDir) -> std::path::PathBuf {
    dir.path().join("preferences.json")
}

fn pref_events(log: &Log) -> usize {
    log.lock().unwrap().iter().filter(|c| c.collection == Collection::Preferences).count()
}

#[test]
fn a_missing_file_gives_nothing_and_revision_0() {
    let (dir, s, _) = open();
    assert_eq!(s.preferences(), (BTreeMap::new(), 0));
    assert!(s.preference_problems().is_empty());
    assert!(!file(&dir).exists());
}

#[test]
fn set_merge_and_remove_with_a_rising_revision() {
    let (dir, s, log) = open();
    assert_eq!(s.set_preferences(patch(&[("orbit:theme", Some("\"dark\"")), ("orbit:rail", Some("[1]"))])).unwrap(), 1);
    assert_eq!(s.set_preferences(patch(&[("orbit:theme", Some("\"light\""))])).unwrap(), 2);
    assert_eq!(s.set_preferences(patch(&[("orbit:theme", Some("\"light\""))])).unwrap(), 2, "no change, no new revision");
    let (values, rev) = s.preferences();
    assert_eq!((rev, values.get("orbit:theme").map(String::as_str), values.get("orbit:rail").map(String::as_str)), (2, Some("\"light\""), Some("[1]")));
    assert_eq!(s.set_preferences(patch(&[("orbit:rail", None), ("orbit:absent", None)])).unwrap(), 3);
    assert_eq!(s.preferences().0.len(), 1);
    let on_disk: serde_json::Value = serde_json::from_str(&fs::read_to_string(file(&dir)).unwrap()).unwrap();
    assert_eq!(on_disk, serde_json::json!({"schema": 1, "values": {"orbit:theme": "\"light\""}}));
    assert_eq!(pref_events(&log), 3);
}

#[test]
fn bad_input_changes_nothing() {
    let (dir, s, log) = open();
    s.set_preferences(patch(&[("orbit:a", Some("1"))])).unwrap();
    let before = fs::read(file(&dir)).unwrap();
    let long_key = format!("orbit:{}", "k".repeat(95));
    let too_long = "x".repeat(PREFS_VALUE_MAX + 1);
    for bad in [
        patch(&[("orbit:ok", Some("1")), ("theme", Some("1"))]),
        patch(&[("orbit:ok", Some("1")), ("orbit:sp ace", Some("1"))]),
        patch(&[("orbit:ok", Some("1")), ("orbit:", Some("1")), ("orbit:é", None)]),
        patch(&[("orbit:ok", Some("1")), (long_key.as_str(), Some("1"))]),
        patch(&[("orbit:ok", Some("1")), ("orbit:big", Some(too_long.as_str()))]),
    ] {
        let err = s.set_preferences(bad).unwrap_err();
        assert!(matches!(err, Error::Invalid { .. }), "{err}");
    }
    let many: BTreeMap<_, _> = (0..PREFS_KEYS_MAX).map(|i| (format!("orbit:k{i}"), Some("1".to_owned()))).collect();
    assert!(s.set_preferences(many).is_err(), "201 keys with the first one");
    // 200 keys of 65 536 characters pass the per-value rule but break the 512 KB file rule.
    let heavy: BTreeMap<_, _> = (0..10).map(|i| (format!("orbit:h{i}"), Some("y".repeat(PREFS_VALUE_MAX)))).collect();
    assert!(s.set_preferences(heavy).is_err());
    assert_eq!(fs::read(file(&dir)).unwrap(), before);
    assert_eq!((s.preferences().1, pref_events(&log)), (1, 1));
    // The exact limits pass.
    s.set_preferences(patch(&[("orbit:max", Some(&"z".repeat(PREFS_VALUE_MAX)))])).unwrap();
    s.set_preferences(patch(&[(&format!("orbit:{}", "k".repeat(94)), Some(""))])).unwrap();
}

#[test]
fn modes_and_no_temp_file() {
    let (dir, s, _) = open();
    s.set_preferences(patch(&[("orbit:a", Some("1"))])).unwrap();
    s.set_preferences(patch(&[("orbit:b", Some("2"))])).unwrap();
    assert_eq!(fs::metadata(file(&dir)).unwrap().permissions().mode() & 0o777, 0o600);
    assert_eq!(fs::metadata(dir.path()).unwrap().permissions().mode() & 0o777, 0o700);
    let names: Vec<_> = fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert!(names.iter().all(|n| !n.ends_with(".tmp")), "{names:?}");
}

#[test]
fn a_hand_edit_is_seen_by_a_poll_step() {
    let (dir, s, log) = open();
    s.set_preferences(patch(&[("orbit:a", Some("1"))])).unwrap();
    s.poll_preferences();
    assert_eq!((s.preferences().1, pref_events(&log)), (1, 1), "an own write is not a change for the poll");
    fs::write(file(&dir), r#"{"schema":1,"extra":true,"values":{"orbit:a":"9","orbit:new":"x"}}"#).unwrap();
    s.poll_preferences();
    let (values, rev) = s.preferences();
    assert_eq!((rev, values.get("orbit:a").map(String::as_str), values.len(), pref_events(&log)), (2, Some("9"), 2, 2));
    s.poll_preferences();
    assert_eq!((s.preferences().1, pref_events(&log)), (2, 2), "no change, no event");
}

#[test]
fn a_hand_edit_before_a_put_is_merged() {
    let (dir, s, _) = open();
    s.set_preferences(patch(&[("orbit:a", Some("1"))])).unwrap();
    fs::write(file(&dir), r#"{"schema":1,"values":{"orbit:a":"1","orbit:hand":"h"}}"#).unwrap();
    s.set_preferences(patch(&[("orbit:b", Some("2"))])).unwrap();
    assert_eq!(s.preferences().0.len(), 3);
}

#[test]
fn an_invalid_hand_edit_keeps_the_last_good_copy_and_lists_a_problem() {
    let (dir, s, log) = open();
    s.set_preferences(patch(&[("orbit:a", Some("secret-value"))])).unwrap();
    let bad = [
        "{not json".to_owned(),
        r#"{"schema":2,"values":{}}"#.to_owned(),
        r#"{"schema":1,"values":{"theme":"x"}}"#.to_owned(),
        r#"{"schema":1,"values":{"orbit:a":5}}"#.to_owned(),
        format!(r#"{{"schema":1,"values":{{"orbit:a":"{}"}}}}"#, "v".repeat(PREFS_VALUE_MAX + 1)),
    ];
    for (i, text) in bad.iter().enumerate() {
        fs::write(file(&dir), format!("{text}{}", " ".repeat(i))).unwrap();
        s.poll_preferences();
        let problems = s.preference_problems();
        assert_eq!(problems.len(), 1, "{text}");
        assert!(!problems[0].contains("secret-value"));
        assert_eq!((s.preferences().0.get("orbit:a").map(String::as_str), s.preferences().1, pref_events(&log)), (Some("secret-value"), 1, 1));
    }
    fs::write(file(&dir), r#"{"schema":1,"values":{"orbit:a":"fixed"}}"#).unwrap();
    s.poll_preferences();
    assert!(s.preference_problems().is_empty());
    assert_eq!(s.preferences().1, 2);
}

#[test]
fn a_symlink_is_refused() {
    let (dir, s, _) = open();
    let target = dir.path().join("elsewhere.json");
    fs::write(&target, r#"{"schema":1,"values":{"orbit:a":"1"}}"#).unwrap();
    std::os::unix::fs::symlink(&target, file(&dir)).unwrap();
    s.poll_preferences();
    assert_eq!(s.preference_problems().len(), 1);
    assert!(s.preferences().0.is_empty());
    let err = s.set_preferences(patch(&[("orbit:b", Some("2"))])).unwrap_err();
    assert!(matches!(err, Error::Rejected { code: "preferences_link", .. }), "{err}");
    assert_eq!(fs::read_to_string(&target).unwrap(), r#"{"schema":1,"values":{"orbit:a":"1"}}"#);
}

#[test]
fn the_file_is_read_at_open() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("preferences.json"), r#"{"schema":1,"values":{"orbit:a":"1"}}"#).unwrap();
    let s = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
    assert_eq!(s.preferences().1, 1);
    assert_eq!(s.preferences().0.len(), 1);
}
