use super::*;
use std::sync::Arc;

/// ADR-058: an old file (schema 11, 40 steps, 10 minutes, a saved halt chord) moves to schema 12 and has no limit.
#[test]
fn a_schema_11_file_moves_to_schema_12_and_the_limits_become_zero() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    {
        let v11 = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..11]).unwrap();
        assert_eq!(v11.schema_version().unwrap(), 11);
        // The reader of this build needs schema 14, so this reads the old row by hand.
        let old: (u32, u32) = v11.lock().query_row("SELECT max_steps, max_minutes FROM computer_settings WHERE id = 1", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(old, (40, 10), "schema 11 default");
        v11.lock().execute("UPDATE computer_settings SET enabled = 1, max_steps = 25, max_minutes = 5, halt_chord = 'cmd+opt+h', live_input = 1 WHERE id = 1", []).unwrap();
    }
    let s = Store::open(dir.path(), noop).unwrap();
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    let now = s.computer_settings().unwrap();
    assert_eq!((now.max_steps, now.max_minutes), (0, 0), "the owner chose no limits");
    assert_eq!((now.enabled, now.halt_chord.as_str(), now.live_input, now.typed_text_preview_chars), (true, "cmd+opt+h", true, 120), "the other fields stay");
    assert!(dir.path().join(format!("{DB_FILE}.pre-v11")).exists(), "the backup of the old file");
}

#[test]
fn a_new_file_has_no_limit_and_zero_is_valid() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
    let d = s.computer_settings().unwrap();
    assert_eq!((d.max_steps, d.max_minutes), (0, 0));
    let patch = |v: serde_json::Value| serde_json::from_value::<ComputerSettingsPatch>(v).unwrap();
    let set = s.update_computer_settings(patch(serde_json::json!({"maxSteps": 1_000_000, "maxMinutes": 100_000}))).unwrap();
    assert_eq!((set.max_steps, set.max_minutes), (1_000_000, 100_000));
    let zero = s.update_computer_settings(patch(serde_json::json!({"maxSteps": 0, "maxMinutes": 0}))).unwrap();
    assert_eq!((zero.max_steps, zero.max_minutes), (0, 0));
    assert!(s.update_computer_settings(patch(serde_json::json!({"maxSteps": 1_000_001}))).is_err());
    assert!(s.update_computer_settings(patch(serde_json::json!({"maxMinutes": 100_001}))).is_err());
}

/// ADR-060: an old file (schema 12, audit rows with no timing) moves to schema 13. Old rows keep NULL timing. New rows keep the numbers.
#[test]
fn a_schema_12_file_moves_to_schema_13_and_old_audit_rows_have_no_timing() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    {
        let v12 = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..12]).unwrap();
        assert_eq!(v12.schema_version().unwrap(), 12);
        v12.lock()
            .execute("INSERT INTO computer_audit (at, session_id, step, action_kind, app_name, verdict, code, effect) VALUES (?1, 's1', 1, 'click', 'Notes', 'allowed', 'ALLOW', 'confirmed')", [crate::time::now_ms()])
            .unwrap();
    }
    let s = Store::open(dir.path(), noop).unwrap();
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    assert!(dir.path().join(format!("{DB_FILE}.pre-v12")).exists(), "the backup of the old file");
    let input = |step: u32, driver_ms, step_ms| ComputerAuditInput {
        session_id: "s1".into(), step, action_kind: "click".into(), app_name: Some("Notes".into()), verdict: "allowed".into(), code: "ALLOW".into(),
        effect: Some("confirmed".into()), driver_ms, step_ms,
    };
    s.append_computer_audit(&[input(2, Some(2500), Some(3100)), input(3, None, Some(4)), input(4, Some(u64::MAX), Some(u64::MAX))], 5).unwrap();
    let rows = s.computer_audit().unwrap();
    let timing = |step: u32| rows.iter().find(|r| r.step == step).map(|r| (r.driver_ms, r.step_ms)).unwrap();
    assert_eq!(timing(1), (None, None), "an old row");
    assert_eq!(timing(2), (Some(2500), Some(3100)));
    assert_eq!(timing(3), (None, Some(4)));
    assert_eq!(timing(4), (Some(86_400_000), Some(86_400_000)), "a huge value is cut to the column limit");
    let json = serde_json::to_string(&rows).unwrap();
    assert!(json.contains("\"driverMs\":2500") && json.contains("\"stepMs\":3100"));
}

/// ADR-061: an old file (schema 13) moves to schema 14. The takeover stop is ON for it (NULL reads as on). The owner can turn it off and on.
#[test]
fn a_schema_13_file_moves_to_schema_14_and_the_takeover_stop_is_on_until_the_owner_turns_it_off() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    {
        let v13 = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..13]).unwrap();
        assert_eq!(v13.schema_version().unwrap(), 13);
        v13.lock().execute("UPDATE computer_settings SET enabled = 1, live_input = 1, halt_chord = 'cmd+opt+h' WHERE id = 1", []).unwrap();
    }
    let s = Store::open(dir.path(), noop).unwrap();
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    assert!(dir.path().join(format!("{DB_FILE}.pre-v13")).exists(), "the backup of the old file");
    let now = s.computer_settings().unwrap();
    assert!(!now.takeover_stop, "an old row is NULL, which means off (ADR-066)");
    assert_eq!((now.enabled, now.live_input, now.halt_chord.as_str()), (true, true, "cmd+opt+h"), "the other fields stay");
    let null: Option<i64> = s.lock().query_row("SELECT takeover_stop FROM computer_settings WHERE id = 1", [], |r| r.get(0)).unwrap();
    assert_eq!(null, None, "the migration writes no value");
    let patch = |v: serde_json::Value| serde_json::from_value::<ComputerSettingsPatch>(v).unwrap();
    assert!(!s.update_computer_settings(patch(serde_json::json!({"takeoverStop": false}))).unwrap().takeover_stop);
    assert!(!s.computer_settings().unwrap().takeover_stop, "off is saved");
    let other = s.update_computer_settings(patch(serde_json::json!({"maxSteps": 5}))).unwrap();
    assert!(!other.takeover_stop, "an unrelated patch keeps the switch");
    assert!(s.update_computer_settings(patch(serde_json::json!({"takeoverStop": true}))).unwrap().takeover_stop);
    assert!(s.lock().execute("UPDATE computer_settings SET takeover_stop = 2 WHERE id = 1", []).is_err(), "the column accepts 0, 1 or NULL");
}

#[test]
fn a_new_file_has_the_takeover_stop_off() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
    assert!(!s.computer_settings().unwrap().takeover_stop);
}
