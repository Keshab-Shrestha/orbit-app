use super::*;
use std::sync::Mutex as StdMutex;
use tempfile::TempDir;

type Log = Arc<StdMutex<Vec<Change>>>;

fn open() -> (TempDir, Store, Log) {
    let dir = tempfile::tempdir().unwrap();
    let log: Log = Arc::default();
    let sink = log.clone();
    let store = Store::open(dir.path(), Arc::new(move |c| sink.lock().unwrap().push(c))).unwrap();
    (dir, store, log)
}

fn quiet(dir: &Path) -> Store {
    Store::open(dir, Arc::new(|_| {})).unwrap()
}

fn new_agent(name: &str) -> NewAgent {
    serde_json::from_value(serde_json::json!({"name": name, "role": "Tester"})).unwrap()
}

fn new_task(title: &str) -> NewTask {
    serde_json::from_value(serde_json::json!({"title": title})).unwrap()
}

fn patch_state(state: TaskState) -> TaskPatch {
    TaskPatch { state: Some(state), ..TaskPatch::default() }
}

#[test]
fn a_new_store_is_empty_private_and_at_the_latest_schema() {
    let (dir, store, _) = open();
    assert!(store.list_agents().unwrap().is_empty());
    assert!(store.list_tasks().unwrap().is_empty());
    assert_eq!(store.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&dir.path().join(DB_FILE)), 0o600);
    let wal = dir.path().join(format!("{DB_FILE}-wal"));
    if wal.exists() {
        assert_eq!(mode(&wal), 0o600);
    }
}

#[test]
fn a_loose_file_is_made_private_and_data_survives_a_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let id = {
        let s = quiet(dir.path());
        s.create_agent(new_agent("Pip")).unwrap().id
    };
    std::fs::set_permissions(dir.path().join(DB_FILE), std::fs::Permissions::from_mode(0o644)).unwrap();
    let s = quiet(dir.path());
    assert_eq!(s.get_agent(&id).unwrap().name, "Pip");
    assert_eq!(std::fs::metadata(dir.path().join(DB_FILE)).unwrap().permissions().mode() & 0o777, 0o600);
}

#[test]
fn migrations_run_in_order_back_up_first_and_refuse_a_newer_file() {
    let dir = tempfile::tempdir().unwrap();
    let one = [Migration { version: 1, sql: "CREATE TABLE a (x INTEGER) STRICT;" }];
    let two = [one[0].clone_for_test(), Migration { version: 2, sql: "CREATE TABLE b (y INTEGER) STRICT; INSERT INTO a VALUES (7);" }];
    let noop: Notifier = Arc::new(|_| {});
    let s1 = Store::open_with(dir.path(), noop.clone(), &one).unwrap();
    s1.lock().execute("INSERT INTO a VALUES (1)", []).unwrap();
    drop(s1);
    let s2 = Store::open_with(dir.path(), noop.clone(), &two).unwrap();
    assert_eq!(s2.schema_version().unwrap(), 2);
    let backup = dir.path().join(format!("{DB_FILE}.pre-v1"));
    assert!(backup.exists());
    assert_eq!(std::fs::metadata(&backup).unwrap().permissions().mode() & 0o777, 0o600);
    let rows: i64 = s2.lock().query_row("SELECT COUNT(*) FROM a", [], |r| r.get(0)).unwrap();
    assert_eq!(rows, 2);
    drop(s2);
    match Store::open_with(dir.path(), noop, &one) {
        Err(Error::SchemaTooNew { found: 2, known: 1 }) => {}
        other => panic!("expected SchemaTooNew, got {:?}", other.map(|_| ())),
    }
}

#[test]
fn a_failed_migration_changes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    let bad = [Migration { version: 1, sql: "CREATE TABLE a (x INTEGER) STRICT; THIS IS NOT SQL;" }];
    assert!(Store::open_with(dir.path(), noop.clone(), &bad).is_err());
    let good = [Migration { version: 1, sql: "CREATE TABLE a (x INTEGER) STRICT;" }];
    assert_eq!(Store::open_with(dir.path(), noop, &good).unwrap().schema_version().unwrap(), 1);
}

impl Migration {
    fn clone_for_test(&self) -> Self {
        Self { version: self.version, sql: self.sql }
    }
}

#[test]
fn agent_round_trip_with_defaults() {
    let (_d, s, _) = open();
    let a = s.create_agent(new_agent("  Pip  ")).unwrap();
    assert_eq!((a.name.as_str(), a.status, a.soul_version, a.model.clone()), ("Pip", AgentStatus::Idle, 1, None));
    assert_eq!(a.soul, "");
    assert!(crate::is_valid_id(&a.id));
    assert_eq!(s.get_agent(&a.id).unwrap(), a);
    let u = s
        .update_agent(&a.id, serde_json::from_value(serde_json::json!({"role": "QA", "model": "m1", "browser": true, "skillIds": ["s1"]})).unwrap())
        .unwrap();
    assert_eq!((u.role.as_str(), u.model.as_deref(), u.browser, u.skill_ids.clone()), ("QA", Some("m1"), true, vec!["s1".to_string()]));
    let cleared = s.update_agent(&a.id, serde_json::from_value(serde_json::json!({"model": null})).unwrap()).unwrap();
    assert_eq!(cleared.model, None);
    s.delete_agent(&a.id).unwrap();
    assert!(matches!(s.get_agent(&a.id), Err(Error::NotFound { .. })));
    assert!(matches!(s.delete_agent(&a.id), Err(Error::NotFound { .. })));
}

#[test]
fn soul_versions_only_grow() {
    let (_d, s, _) = open();
    let a = s.create_agent(new_agent("Pip")).unwrap();
    let v2 = s.add_soul_version(&a.id, "warm").unwrap();
    let v3 = s.add_soul_version(&a.id, "precise").unwrap();
    assert_eq!((v2.version, v3.version), (2, 3));
    assert!(matches!(s.add_soul_version(&a.id, "precise"), Err(Error::Conflict { code: "soul_unchanged", .. })));
    let versions = s.soul_versions(&a.id).unwrap();
    assert_eq!(versions.iter().map(|v| v.version).collect::<Vec<_>>(), [3, 2, 1]);
    assert_eq!((versions[1].text.as_str(), versions[0].saved_at > 0), ("warm", true));
    let now = s.get_agent(&a.id).unwrap();
    assert_eq!((now.soul_version, now.soul.as_str()), (3, "precise"));
    // The database refuses an edit of an old version, even by hand.
    let err = s.lock().execute("UPDATE agent_souls SET body = 'x' WHERE version = 1", []).unwrap_err();
    assert!(err.to_string().contains("append-only"), "{err}");
}

#[test]
fn a_soul_given_at_creation_is_version_one() {
    let (_d, s, _) = open();
    let new: NewAgent = serde_json::from_value(serde_json::json!({"name": "A", "role": "r", "soul": "be kind", "tier": "manager", "department": "Ops"})).unwrap();
    let a = s.create_agent(new).unwrap();
    assert_eq!((a.soul.as_str(), a.soul_version, a.tier, a.department.as_deref()), ("be kind", 1, AgentTier::Manager, Some("Ops")));
}

#[test]
fn pause_resume_and_the_statuses_only_a_run_may_set() {
    let (_d, s, _) = open();
    let a = s.create_agent(new_agent("Pip")).unwrap();
    let set = |status| AgentPatch { status: Some(status), ..AgentPatch::default() };
    assert_eq!(s.update_agent(&a.id, set(AgentStatus::Paused)).unwrap().status, AgentStatus::Paused);
    assert_eq!(s.update_agent(&a.id, set(AgentStatus::Idle)).unwrap().status, AgentStatus::Idle);
    assert!(matches!(s.update_agent(&a.id, set(AgentStatus::Working)), Err(Error::Invalid { field: "status", .. })));
    assert!(matches!(s.update_agent(&a.id, set(AgentStatus::Failed)), Err(Error::Invalid { .. })));
}

#[test]
fn reports_to_cannot_loop_and_a_delete_clears_the_link() {
    let (_d, s, _) = open();
    let (a, b, c) = (s.create_agent(new_agent("A")).unwrap(), s.create_agent(new_agent("B")).unwrap(), s.create_agent(new_agent("C")).unwrap());
    let to = |m: &str| serde_json::from_value::<AgentPatch>(serde_json::json!({"reportsTo": m})).unwrap();
    s.update_agent(&b.id, to(&a.id)).unwrap();
    s.update_agent(&c.id, to(&b.id)).unwrap();
    for (who, boss) in [(&a.id, &c.id), (&a.id, &a.id), (&b.id, &c.id)] {
        assert!(matches!(s.update_agent(who, to(boss)), Err(Error::Conflict { code: "manager_loop", .. })), "{who} -> {boss}");
    }
    assert!(matches!(s.update_agent(&a.id, to(&crate::new_id())), Err(Error::Invalid { field: "reportsTo", .. })));
    s.delete_agent(&a.id).unwrap();
    assert_eq!(s.get_agent(&b.id).unwrap().reports_to, None);
    assert_eq!(s.get_agent(&c.id).unwrap().reports_to.as_deref(), Some(b.id.as_str()));
}

#[test]
fn agent_input_is_validated() {
    let (_d, s, _) = open();
    let bad = |v: serde_json::Value| s.create_agent(serde_json::from_value(v).unwrap());
    assert!(matches!(bad(serde_json::json!({"name": " ", "role": "r"})), Err(Error::Invalid { field: "name", .. })));
    assert!(bad(serde_json::json!({"name": "x".repeat(81), "role": "r"})).is_err());
    assert!(bad(serde_json::json!({"name": "ok", "role": "r".repeat(201)})).is_err());
    assert!(bad(serde_json::json!({"name": "ok", "role": "r", "soul": "x".repeat(20_001)})).is_err());
    assert!(serde_json::from_value::<NewAgent>(serde_json::json!({"name": "a", "role": "r", "tier": "boss"})).is_err());
    assert!(serde_json::from_value::<NewAgent>(serde_json::json!({"name": "a", "role": "r", "kit": "think"})).is_err(), "kit is gone");
    assert!(serde_json::from_value::<NewAgent>(serde_json::json!({"name": "a", "role": "r", "id": "x"})).is_err());
    assert!(matches!(s.get_agent("nope"), Err(Error::Invalid { field: "id", .. })));
    assert!(matches!(s.get_agent(&crate::new_id()), Err(Error::NotFound { .. })));
    // Text that looks like SQL is data.
    let a = s.create_agent(new_agent("x'); DROP TABLE agents; --")).unwrap();
    assert_eq!(s.list_agents().unwrap().len(), 1);
    assert_eq!(a.name, "x'); DROP TABLE agents; --");
}

#[test]
fn folder_grants_require_absolute_paths() {
    let (_d, s, _) = open();
    let agent = s.create_agent(new_agent("Pip")).unwrap();
    for bad in ["project/src", "~/project"] {
        let patch = serde_json::from_value(serde_json::json!({"folderGrants": [bad]})).unwrap();
        assert!(matches!(s.update_agent(&agent.id, patch), Err(Error::Invalid { field: "folderGrants", .. })));
    }
    let patch = serde_json::from_value(serde_json::json!({"folderGrants": ["/tmp/project"]})).unwrap();
    assert_eq!(s.update_agent(&agent.id, patch).unwrap().folder_grants, ["/tmp/project"]);
}

#[test]
fn task_round_trip_and_ordering() {
    let (_d, s, _) = open();
    let agent = s.create_agent(new_agent("Pip")).unwrap();
    let t1 = s.create_task(new_task("First")).unwrap();
    let t2 = s
        .create_task(serde_json::from_value(serde_json::json!({"title": "Second", "detail": "d\nd", "agentId": agent.id, "labels": ["a", "b"]})).unwrap())
        .unwrap();
    assert_eq!((t1.state, t1.labels.len(), t1.rating, t1.plan_id.clone()), (TaskState::Queued, 0, None, None));
    assert_eq!((t2.agent_id.as_deref(), t2.labels.clone()), (Some(agent.id.as_str()), vec!["a".to_string(), "b".to_string()]));
    assert_eq!(s.list_tasks().unwrap().iter().map(|t| t.title.as_str()).collect::<Vec<_>>(), ["First", "Second"]);
    let u = s
        .update_task(&t1.id, serde_json::from_value(serde_json::json!({"title": "One", "rating": 4, "agentId": agent.id})).unwrap())
        .unwrap();
    assert_eq!((u.title.as_str(), u.rating, u.agent_id.as_deref()), ("One", Some(4), Some(agent.id.as_str())));
    let cleared = s.update_task(&t1.id, serde_json::from_value(serde_json::json!({"rating": null, "agentId": null})).unwrap()).unwrap();
    assert_eq!((cleared.rating, cleared.agent_id), (None, None));
    assert!(u.updated_at >= t1.updated_at);
    s.delete_task(&t1.id).unwrap();
    assert!(matches!(s.get_task(&t1.id), Err(Error::NotFound { .. })));
    assert!(matches!(s.create_task(serde_json::from_value(serde_json::json!({"title": "x", "agentId": crate::new_id()})).unwrap()), Err(Error::Invalid { field: "agentId", .. })));
}

#[test]
fn task_moves_follow_the_rules_and_leave_events() {
    let (_d, s, _) = open();
    let t = s.create_task(new_task("T")).unwrap();
    assert_eq!(s.update_task(&t.id, patch_state(TaskState::Held)).unwrap().state, TaskState::Held);
    assert!(matches!(s.update_task(&t.id, patch_state(TaskState::Running)), Err(Error::Conflict { code: "illegal_move", .. })));
    assert!(matches!(s.update_task(&t.id, patch_state(TaskState::Failed)), Err(Error::Conflict { .. })));
    assert_eq!(s.update_task(&t.id, patch_state(TaskState::Held)).unwrap().state, TaskState::Held); // same state: no move
    s.update_task(&t.id, patch_state(TaskState::Done)).unwrap();
    s.update_task(&t.id, patch_state(TaskState::Queued)).unwrap();
    let events = s.task_detail(&t.id).unwrap().events;
    assert_eq!(events.iter().map(|e| e.text.as_str()).collect::<Vec<_>>(), ["Moved from Queued to Quiet", "Moved from Quiet to Done", "Moved from Done to Queued"]);
    assert!(events.iter().all(|e| e.kind == "state"));
    // Every pair in the table, once: the table in this file is the rule.
    let all = [TaskState::Queued, TaskState::Running, TaskState::NeedsYou, TaskState::Held, TaskState::Done, TaskState::Failed];
    let legal = all.iter().flat_map(|f| all.iter().map(move |t| (*f, *t))).filter(|(f, t)| can_move(*f, *t)).count();
    assert_eq!(legal, 10);
}

#[test]
fn task_run_moves_bypass_owner_rules_and_record_each_change_once() {
    let (_d, s, _) = open();
    let task = s.create_task(new_task("T")).unwrap();
    for (lane, expected) in [
        (TaskRunLane::NeedsYou, TaskState::NeedsYou),
        (TaskRunLane::Running, TaskState::Running),
        (TaskRunLane::Failed, TaskState::Failed),
        (TaskRunLane::Running, TaskState::Running),
        (TaskRunLane::Held, TaskState::Held),
        (TaskRunLane::Running, TaskState::Running),
        (TaskRunLane::Done, TaskState::Done),
    ] {
        assert_eq!(s.move_task_from_run(&task.id, lane).unwrap().state, expected);
        assert_eq!(s.move_task_from_run(&task.id, lane).unwrap().state, expected);
    }
    let events = s.task_detail(&task.id).unwrap().events;
    assert_eq!(events.len(), 7);
    assert!(events.iter().all(|event| event.kind == "state"));
}

#[test]
fn stale_run_updates_keep_a_review_done_but_a_new_run_can_reopen_it() {
    let (_d, s, _) = open();
    let task = s.create_task(new_task("T")).unwrap();
    let done = s.update_task(&task.id, TaskPatch { state: Some(TaskState::Done), ..TaskPatch::default() }).unwrap();
    assert_eq!(
        s.move_task_from_run_since(&task.id, TaskRunLane::NeedsYou, Some(done.updated_at - 1)).unwrap().state,
        TaskState::Done,
    );
    assert_eq!(
        s.move_task_from_run_since(&task.id, TaskRunLane::NeedsYou, Some(done.updated_at + 1)).unwrap().state,
        TaskState::NeedsYou,
    );
}

#[test]
fn late_task_run_review_does_not_reopen_a_completed_workflow_step() {
    let (_d, s, _) = open();
    let task = s.create_task(NewTask { labels: Some(vec!["wf:example".to_owned()]), ..new_task("T") }).unwrap();
    s.move_task_from_run(&task.id, TaskRunLane::Running).unwrap();
    s.move_task_from_run(&task.id, TaskRunLane::Done).unwrap();
    assert_eq!(s.move_task_from_run(&task.id, TaskRunLane::NeedsYou).unwrap().state, TaskState::Done);
    assert_eq!(s.task_detail(&task.id).unwrap().events.len(), 2);
}

#[test]
fn notes_are_logged_and_checked() {
    let (_d, s, _) = open();
    let t = s.create_task(new_task("T")).unwrap();
    s.add_note(&t.id, "  call the supplier  ").unwrap();
    let detail = s.task_detail(&t.id).unwrap();
    assert_eq!((detail.events[0].kind.as_str(), detail.events[0].text.as_str()), ("note", "call the supplier"));
    assert!(detail.report.is_none() && detail.checkpoints.is_empty());
    assert!(matches!(s.add_note(&t.id, "   "), Err(Error::Invalid { field: "text", .. })));
    assert!(s.add_note(&t.id, &"x".repeat(4001)).is_err());
    assert!(matches!(s.add_note(&crate::new_id(), "x"), Err(Error::NotFound { .. })));
}

#[test]
fn deleting_an_agent_keeps_its_tasks_and_deleting_a_task_drops_its_events() {
    let (_d, s, log) = open();
    let a = s.create_agent(new_agent("A")).unwrap();
    let t = s.create_task(serde_json::from_value(serde_json::json!({"title": "T", "agentId": a.id})).unwrap()).unwrap();
    s.add_note(&t.id, "n").unwrap();
    log.lock().unwrap().clear();
    s.delete_agent(&a.id).unwrap();
    assert_eq!(s.get_task(&t.id).unwrap().agent_id, None);
    let seen = log.lock().unwrap().clone();
    assert_eq!(seen[0], Change { collection: Collection::Agents, id: Some(a.id.clone()), kind: ChangeKind::Deleted });
    assert_eq!(seen[1], Change { collection: Collection::Tasks, id: None, kind: ChangeKind::Updated });
    s.delete_task(&t.id).unwrap();
    let left: i64 = s.lock().query_row("SELECT COUNT(*) FROM task_events", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 0);
}

#[test]
fn usage_counts_open_and_done_tasks() {
    let (_d, s, _) = open();
    let a = s.create_agent(new_agent("A")).unwrap();
    let mk = || s.create_task(serde_json::from_value(serde_json::json!({"title": "T", "agentId": a.id})).unwrap()).unwrap();
    let (t1, _t2) = (mk(), mk());
    s.update_task(&t1.id, patch_state(TaskState::Done)).unwrap();
    assert_eq!(s.agent_usage(&a.id).unwrap(), AgentUsage { tokens_today: 0, tasks_done_today: 1, open_jobs: 1 });
}

#[test]
fn changes_are_sent_after_each_commit_and_not_for_failures() {
    let (_d, s, log) = open();
    let a = s.create_agent(new_agent("A")).unwrap();
    s.add_soul_version(&a.id, "x").unwrap();
    let t = s.create_task(new_task("T")).unwrap();
    let _ = s.update_task(&t.id, patch_state(TaskState::Running)); // refused
    let _ = s.create_agent(new_agent(" ")); // refused
    s.delete_task(&t.id).unwrap();
    let kinds: Vec<_> = log.lock().unwrap().iter().map(|c| (c.collection, c.kind)).collect();
    assert_eq!(
        kinds,
        [
            (Collection::Agents, ChangeKind::Created),
            (Collection::Agents, ChangeKind::Updated),
            (Collection::Tasks, ChangeKind::Created),
            (Collection::Tasks, ChangeKind::Deleted),
        ]
    );
    let json = serde_json::to_value(&log.lock().unwrap()[0]).unwrap();
    assert_eq!(json, serde_json::json!({"collection": "agents", "id": a.id, "kind": "created"}));
}

#[test]
fn many_threads_write_without_loss_or_error() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(quiet(dir.path()));
    let handles: Vec<_> = (0..8)
        .map(|n| {
            let s = store.clone();
            std::thread::spawn(move || {
                for i in 0..25 {
                    let t = s.create_task(new_task(&format!("t{n}-{i}"))).unwrap();
                    s.add_note(&t.id, "n").unwrap();
                    let _ = s.list_tasks().unwrap();
                }
            })
        })
        .collect();
    for h in handles {
        h.join().unwrap();
    }
    assert_eq!(store.list_tasks().unwrap().len(), 200);
    // A second connection (another process) can read and write while the first stays open.
    let other = quiet(dir.path());
    other.create_task(new_task("from the other")).unwrap();
    assert_eq!(store.list_tasks().unwrap().len(), 201);
}

#[test]
fn populated_v8_and_v9_files_upgrade_to_v10_without_losing_owner_data() {
    for version in [8, 9] {
        let dir = tempfile::tempdir().unwrap();
        let notify: Notifier = Arc::new(|_| {});
        let old = Store::open_with(dir.path(), notify.clone(), &MIGRATIONS[..version]).unwrap();
        let agent = super::tests_tier::old_agent(&old, "Keep my model");
        let rule = "11111111-1111-4111-8111-111111111111";
        old.lock().execute("INSERT INTO router_allow(provider, model, tier, max_effort) VALUES ('codex', 'fixture-model', 'deep', 'high')", []).unwrap();
        old.lock().execute("INSERT INTO router_rules(id, position, name, action, a_provider, a_model, a_effort) VALUES (?1, 1, 'Owner rule', 'use', 'codex', 'fixture-model', 'high')", [rule]).unwrap();
        old.lock().execute("INSERT INTO router_rule_fallbacks(rule_id, position, provider, model) VALUES (?1, 1, 'claudeAgent', 'fixture-backup')", [rule]).unwrap();
        old.lock().execute("INSERT INTO router_decisions(at, thread_id, category, rule_id, outcome, reason_code, from_provider, from_model, to_provider, to_model) VALUES (1, 'fixture-thread', 'chat', ?1, 'override', 'rule_match', 'codex', 'original', 'codex', 'fixture-model')", [rule]).unwrap();
        if version == 9 {
            old.lock().execute("INSERT INTO router_allow_providers(provider, allow_all) VALUES ('codex', 1)", []).unwrap();
        }
        drop(old);
        let upgraded = quiet(dir.path());
        assert_eq!(upgraded.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
        assert_eq!(upgraded.get_agent(&agent.id).unwrap().name, "Keep my model");
        let conn = upgraded.lock();
        let model: (String, String, String) = conn.query_row("SELECT a_model, a_effort, target_kind FROM router_rules WHERE id = ?1", [rule], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        assert_eq!(model, ("fixture-model".into(), "high".into(), "model".into()));
        assert_eq!(conn.query_row("SELECT model FROM router_rule_fallbacks WHERE rule_id = ?1", [rule], |r| r.get::<_, String>(0)).unwrap(), "fixture-backup");
        assert_eq!(conn.query_row("SELECT reviewed FROM router_allow WHERE model = 'fixture-model'", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM router_decisions", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        drop(conn);
        assert!(!upgraded.computer_settings().unwrap().enabled);
        let backup = dir.path().join(format!("{DB_FILE}.pre-v{version}"));
        assert_eq!(std::fs::metadata(&backup).unwrap().permissions().mode() & 0o777, 0o600);
        let backup = Connection::open(backup).unwrap();
        assert_eq!(migrate::version(&backup).unwrap(), version as u32);
        assert_eq!(backup.query_row("SELECT COUNT(*) FROM router_rules WHERE id = ?1", [rule], |r| r.get::<_, i64>(0)).unwrap(), 1);
        drop(upgraded);
        assert!(matches!(Store::open_with(dir.path(), notify, &MIGRATIONS[..version]), Err(Error::SchemaTooNew { found: LATEST_SCHEMA_VERSION, .. })));
    }
}

// G1: a task may have a parent.
fn child_of(title: &str, parent: &str) -> NewTask {
    serde_json::from_value(serde_json::json!({"title": title, "parentId": parent})).unwrap()
}

#[test]
fn a_task_made_with_a_parent_keeps_it_in_list_and_get() {
    let (_dir, s, _) = open();
    let top = s.create_task(new_task("Goal")).unwrap();
    assert_eq!(top.parent_id, None);
    let kid = s.create_task(child_of("Part", &top.id)).unwrap();
    assert_eq!(kid.parent_id.as_deref(), Some(top.id.as_str()));
    assert_eq!(s.get_task(&kid.id).unwrap().parent_id, kid.parent_id);
    assert_eq!(serde_json::to_value(&kid).unwrap()["parentId"], top.id);
    assert_eq!(serde_json::to_value(&top).unwrap()["parentId"], serde_json::Value::Null);
    assert_eq!(s.list_tasks().unwrap().iter().filter(|t| t.parent_id.is_some()).count(), 1);
}

#[test]
fn a_task_with_an_unknown_parent_is_refused() {
    let (_dir, s, _) = open();
    let err = s.create_task(child_of("Part", "11111111-1111-4111-8111-111111111111")).unwrap_err();
    assert!(matches!(err, Error::Invalid { field: "parentId", .. }), "{err:?}");
    assert!(s.list_tasks().unwrap().is_empty());
}

#[test]
fn a_chain_of_parents_longer_than_ten_is_refused() {
    let (_dir, s, _) = open();
    let mut last = s.create_task(new_task("t1")).unwrap();
    for n in 2..=10 {
        last = s.create_task(child_of(&format!("t{n}"), &last.id)).unwrap(); // chains of 2 to 10 tasks
    }
    let err = s.create_task(child_of("t11", &last.id)).unwrap_err();
    assert!(matches!(err, Error::Invalid { field: "parentId", .. }), "{err:?}");
    assert_eq!(s.list_tasks().unwrap().len(), 10);
}

#[test]
fn deleting_a_parent_makes_its_children_top_tasks() {
    let (_dir, s, _) = open();
    let top = s.create_task(new_task("Goal")).unwrap();
    let kid = s.create_task(child_of("Part", &top.id)).unwrap();
    s.delete_task(&top.id).unwrap();
    assert_eq!(s.get_task(&kid.id).unwrap().parent_id, None);
}

#[test]
fn a_schema_23_file_moves_to_latest_with_a_backup_and_old_tasks_have_no_parent() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    {
        let s = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..23]).unwrap();
        assert_eq!(s.schema_version().unwrap(), 23);
        s.lock().execute("INSERT INTO tasks (id, title, detail, labels, created_at, updated_at) VALUES ('55555555-5555-4555-8555-555555555555', 'Old', '', '[]', 1, 1)", []).unwrap();
    }
    let s = Store::open(dir.path(), noop).unwrap();
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    let old = s.get_task("55555555-5555-4555-8555-555555555555").unwrap();
    assert_eq!((old.title.as_str(), old.parent_id), ("Old", None));
    assert!(dir.path().join(format!("{DB_FILE}.pre-v23")).exists(), "a copy of the schema 23 file was made first");
    let child = s.create_task(child_of("New", &old.id)).unwrap();
    assert_eq!(child.parent_id.as_deref(), Some(old.id.as_str()));
}

#[test]
fn a_schema_27_file_gets_max_runs_3_for_every_agent_with_a_backup() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    let id = {
        let old = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..27]).unwrap();
        assert_eq!(old.schema_version().unwrap(), 27);
        super::tests_tier::old_agent(&old, "Old").id
    };
    let s = Store::open(dir.path(), noop).unwrap();
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    assert_eq!(s.get_agent(&id).unwrap().max_runs, 3);
    assert!(dir.path().join(format!("{DB_FILE}.pre-v27")).exists());
    assert!(s.lock().execute("UPDATE agents SET max_runs = 11", []).is_err(), "the column refuses 11");
}

fn note_patch(v: serde_json::Value) -> TaskPatch {
    serde_json::from_value(v).unwrap()
}

#[test]
fn a_rating_note_round_trips_clears_and_keeps_its_limits() {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
    let t = s.create_task(new_task("T")).unwrap();
    assert_eq!(serde_json::to_value(&t).unwrap()["ratingNote"], serde_json::Value::Null);
    let u = s.update_task(&t.id, note_patch(serde_json::json!({"rating": 2, "ratingNote": "  Wrong file\nand tab\t "}))).unwrap();
    assert_eq!((u.rating, u.rating_note.as_deref()), (Some(2), Some("Wrong file\nand tab")));
    assert_eq!(serde_json::to_value(&u).unwrap()["ratingNote"], "Wrong file\nand tab");
    let u = s.update_task(&t.id, note_patch(serde_json::json!({"rating": null}))).unwrap();
    assert_eq!((u.rating, u.rating_note.as_deref()), (None, Some("Wrong file\nand tab")), "a null rating keeps the note");
    assert_eq!(s.update_task(&t.id, note_patch(serde_json::json!({"ratingNote": null}))).unwrap().rating_note, None);
    s.update_task(&t.id, note_patch(serde_json::json!({"ratingNote": "x"}))).unwrap();
    assert_eq!(s.update_task(&t.id, note_patch(serde_json::json!({"ratingNote": "  \n "}))).unwrap().rating_note, None);
    let ok = s.update_task(&t.id, note_patch(serde_json::json!({"ratingNote": "a".repeat(500)}))).unwrap();
    assert_eq!(ok.rating_note.map(|n| n.len()), Some(500));
    assert!(s.update_task(&t.id, note_patch(serde_json::json!({"ratingNote": "a".repeat(501)}))).is_err());
    assert!(s.update_task(&t.id, note_patch(serde_json::json!({"ratingNote": "bad\u{7}"}))).is_err());
    assert_eq!(s.get_task(&t.id).unwrap().rating_note.map(|n| n.len()), Some(500), "a refused patch changes nothing");
    assert_eq!(s.list_tasks().unwrap()[0].rating_note.as_ref().map(|n| n.len()), Some(500));
}

#[test]
fn a_schema_29_file_keeps_tasks_and_ratings_and_gets_a_null_note() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    let id = {
        let old = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..29]).unwrap();
        assert_eq!(old.schema_version().unwrap(), 29);
        let id = "66666666-6666-4666-8666-666666666666".to_owned();
        old.lock().execute("INSERT INTO tasks (id, title, detail, labels, rating, created_at, updated_at) VALUES (?1, 'Old', '', '[]', 3, 1, 1)", [&id]).unwrap();
        id
    };
    let s = Store::open(dir.path(), noop).unwrap();
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    let t = s.get_task(&id).unwrap();
    assert_eq!((t.title.as_str(), t.rating, t.rating_note), ("Old", Some(3), None));
    assert!(dir.path().join(format!("{DB_FILE}.pre-v29")).exists());
}
