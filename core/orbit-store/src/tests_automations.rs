//! Schema 4 (ADR-026): migration from a schema 3 file, workflows, routines, run records.
use super::*;
use serde_json::json;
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

fn agent(s: &Store, name: &str) -> Agent {
    s.create_agent(serde_json::from_value(json!({"name": name, "role": "Tester"})).unwrap()).unwrap()
}

fn new_workflow(value: serde_json::Value) -> NewWorkflow {
    serde_json::from_value(value).unwrap()
}

fn workflow(s: &Store, name: &str) -> Workflow {
    s.create_workflow(new_workflow(json!({"name": name, "trigger": {"kind": "manual"}}))).unwrap()
}

fn patch(value: serde_json::Value) -> WorkflowPatch {
    serde_json::from_value(value).unwrap()
}

fn invalid_field(err: Error) -> &'static str {
    match err {
        Error::Invalid { field, .. } => field,
        other => panic!("expected Invalid, got {other:?}"),
    }
}

fn seen(log: &Log) -> Vec<(Collection, ChangeKind, bool)> {
    log.lock().unwrap().drain(..).map(|c| (c.collection, c.kind, c.id.is_some())).collect()
}

fn count(s: &Store, table: &str) -> i64 {
    // The table names are literals of these tests.
    s.lock().query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0)).unwrap()
}

#[test]
fn a_schema_3_file_moves_to_schema_4_with_a_backup_and_keeps_its_data() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    let (agent_id, task_id) = {
        let v3 = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..3]).unwrap();
        assert_eq!(v3.schema_version().unwrap(), 3);
        let a = super::tests_tier::old_agent(&v3, "Pip");
        // The current code writes the parent column, so an old file is filled with plain SQL.
        let t = "33333333-3333-4333-8333-333333333333".to_owned();
        v3.lock().execute("INSERT INTO tasks (id, title, detail, agent_id, labels, created_at, updated_at) VALUES (?1, 'Keep me', '', ?2, '[]', 1, 1)", [&t, &a.id]).unwrap();
        (a.id, t)
    };
    let s = Store::open(dir.path(), noop.clone()).unwrap();
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    assert_eq!(s.get_agent(&agent_id).unwrap().name, "Pip");
    assert_eq!(s.get_task(&task_id).unwrap().agent_id.as_deref(), Some(agent_id.as_str()));
    for table in ["workflows", "workflow_steps", "workflow_nodes", "routines", "automation_runs"] {
        assert_eq!(count(&s, table), 0, "{table} starts empty");
    }
    let backup = dir.path().join(format!("{DB_FILE}.pre-v3"));
    assert_eq!(std::fs::metadata(&backup).unwrap().permissions().mode() & 0o777, 0o600);
    let b = rusqlite::Connection::open(&backup).unwrap();
    let has = |name: &str| b.query_row("SELECT COUNT(*) FROM sqlite_master WHERE name = ?1", [name], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!((has("workflows"), has("tasks")), (0, 1), "the backup is a schema 3 file");
    drop(s);
    // A build that knows only schema 3 refuses the schema 4 file.
    match Store::open_with(dir.path(), noop, &MIGRATIONS[..3]) {
        Err(Error::SchemaTooNew { found: LATEST_SCHEMA_VERSION, known: 3 }) => {}
        other => panic!("expected SchemaTooNew, got {:?}", other.map(|_| ())),
    }
}

#[test]
fn a_workflow_round_trips_with_the_documented_defaults() {
    let (_d, s, log) = open();
    let w = workflow(&s, "  Monday brief  ");
    assert_eq!((w.name.as_str(), w.enabled, w.last_run_at), ("Monday brief", true, None));
    assert_eq!(w.trigger, Trigger::Manual {});
    assert!(w.steps.is_empty());
    assert_eq!(w.layout, Layout::from([("trigger".to_owned(), NodePosition { x: 0.0, y: 0.0 })]));
    assert!(crate::is_valid_id(&w.id));
    assert_eq!(s.get_workflow(&w.id).unwrap(), w);
    assert_eq!(s.list_workflows().unwrap(), vec![w.clone()]);
    let a = agent(&s, "Kame");
    let steps = json!([{"id": "s1", "agentId": a.id, "prompt": "Find items"}, {"id": "s2", "agentId": "", "prompt": ""}]);
    let layout = json!({"trigger": {"x": 0, "y": 0}, "s1": {"x": 296.5, "y": 32}, "s2": {"x": -10, "y": 0}});
    let u = s
        .update_workflow(&w.id, patch(json!({"name": "Brief", "enabled": false, "trigger": {"kind": "schedule", "every": "Every Mon, Wed at 08:00 (Asia/Tokyo)"}, "steps": steps, "layout": layout})))
        .unwrap();
    assert_eq!((u.name.as_str(), u.enabled), ("Brief", false));
    assert_eq!(u.trigger, Trigger::Schedule { every: "Every Mon, Wed at 08:00 (Asia/Tokyo)".into() });
    assert_eq!(u.steps.iter().map(|x| (x.id.as_str(), x.agent_id.as_str())).collect::<Vec<_>>(), [("s1", a.id.as_str()), ("s2", "")]);
    assert_eq!(u.layout["s1"], NodePosition { x: 296.5, y: 32.0 });
    assert_eq!(s.get_workflow(&w.id).unwrap(), u);
    // The JSON shape equals the web type.
    let v = serde_json::to_value(&u).unwrap();
    assert_eq!(v["trigger"], json!({"kind": "schedule", "every": "Every Mon, Wed at 08:00 (Asia/Tokyo)"}));
    assert_eq!(v["steps"][0], json!({"id": "s1", "agentId": a.id, "prompt": "Find items"}));
    assert_eq!(v["lastRunAt"], json!(null));
    s.delete_workflow(&w.id).unwrap();
    assert!(matches!(s.get_workflow(&w.id), Err(Error::NotFound { .. })));
    assert!(matches!(s.delete_workflow(&w.id), Err(Error::NotFound { .. })));
    assert_eq!(count(&s, "workflow_steps") + count(&s, "workflow_nodes"), 0, "children go with the workflow");
    assert_eq!(
        seen(&log).into_iter().filter(|(c, _, _)| *c == Collection::Workflows).map(|(_, k, _)| k).collect::<Vec<_>>(),
        [ChangeKind::Created, ChangeKind::Updated, ChangeKind::Deleted]
    );
}

#[test]
fn the_schedule_text_is_kept_as_written_and_only_length_and_characters_are_checked() {
    let (_d, s, _) = open();
    for every in ["Every 15 minutes", "Every weekday at 08:30", "Once on 2026-12-01 at 09:00", "*/5 9-17 * * 1-5", "Mondays at 8:00", "Every day at 08:00 (America/Argentina/Buenos_Aires)"] {
        let w = s.create_workflow(new_workflow(json!({"name": "w", "trigger": {"kind": "schedule", "every": every}}))).unwrap();
        assert_eq!(w.trigger, Trigger::Schedule { every: every.into() });
    }
    for bad in ["", "   ", "Every day; DROP TABLE workflows", "Every <b>day</b>", &"x".repeat(201), "line\nbreak"] {
        let err = s.create_workflow(new_workflow(json!({"name": "w", "trigger": {"kind": "schedule", "every": bad}}))).unwrap_err();
        assert_eq!(invalid_field(err), "trigger.every", "{bad:?}");
    }
    let e = s.create_workflow(new_workflow(json!({"name": "w", "trigger": {"kind": "event", "name": "site.issue.opened"}}))).unwrap();
    assert_eq!(e.trigger, Trigger::Event { name: "site.issue.opened".into() });
    assert_eq!(invalid_field(s.create_workflow(new_workflow(json!({"name": "w", "trigger": {"kind": "event", "name": "a b"}}))).unwrap_err()), "trigger.name");
    assert!(serde_json::from_value::<NewWorkflow>(json!({"name": "w", "trigger": {"kind": "cron"}})).is_err());
    assert!(serde_json::from_value::<NewWorkflow>(json!({"name": "w", "trigger": {"kind": "manual", "every": "x"}})).is_err());
}

#[test]
fn steps_are_checked() {
    let (_d, s, _) = open();
    let w = workflow(&s, "w");
    let step = |id: &str, agent: &str| json!({"id": id, "agentId": agent, "prompt": "p"});
    let nine: Vec<_> = (1..=9).map(|n| step(&format!("s{n}"), "")).collect();
    assert_eq!(invalid_field(s.update_workflow(&w.id, patch(json!({"steps": nine}))).unwrap_err()), "steps");
    let eight: Vec<_> = (1..=8).map(|n| step(&format!("s{n}"), "")).collect();
    assert_eq!(s.update_workflow(&w.id, patch(json!({"steps": eight}))).unwrap().steps.len(), 8);
    for bad in [json!([step("s1", ""), step("s1", "")]), json!([step("trigger", "")]), json!([step("a b", "")]), json!([step("", "")]), json!([step("s1", "nope")])] {
        assert!(matches!(s.update_workflow(&w.id, patch(json!({"steps": bad}))), Err(Error::Invalid { .. })));
    }
    let unknown = "00000000-0000-4000-8000-000000000000";
    assert_eq!(invalid_field(s.update_workflow(&w.id, patch(json!({"steps": [step("s1", unknown)]}))).unwrap_err()), "steps.agentId");
    let long = json!([{"id": "s1", "agentId": "", "prompt": "x".repeat(20_001)}]);
    assert_eq!(invalid_field(s.update_workflow(&w.id, patch(json!({"steps": long}))).unwrap_err()), "steps.prompt");
    assert_eq!(s.get_workflow(&w.id).unwrap().steps.len(), 8, "a refused patch changed nothing");
    assert!(serde_json::from_value::<WorkflowPatch>(json!({"lastRunAt": "2026-01-01T00:00:00Z"})).is_err());
}

#[test]
fn positions_are_saved_checked_and_follow_the_steps() {
    let (_d, s, _) = open();
    let w = s
        .create_workflow(new_workflow(json!({
            "name": "w", "trigger": {"kind": "manual"},
            "steps": [{"id": "s1", "agentId": "", "prompt": ""}, {"id": "s2", "agentId": "", "prompt": ""}],
            "layout": {"trigger": {"x": 0, "y": 0}, "s1": {"x": 296, "y": 32}, "s2": {"x": 592, "y": 0}}
        })))
        .unwrap();
    // A save of one position sends the whole layout (what the canvas does).
    let moved = s.update_workflow(&w.id, patch(json!({"layout": {"trigger": {"x": 0, "y": 0}, "s1": {"x": 300.25, "y": -40}, "s2": {"x": 592, "y": 0}}}))).unwrap();
    assert_eq!(moved.layout["s1"], NodePosition { x: 300.25, y: -40.0 });
    assert_eq!(moved.steps, w.steps, "a position save does not touch the steps");
    for bad in [json!({"s1": {"x": 100_001, "y": 0}}), json!({"s1": {"x": 0, "y": -1e9}}), json!({"s9": {"x": 0, "y": 0}}), json!({"a b": {"x": 0, "y": 0}})] {
        assert!(matches!(s.update_workflow(&w.id, patch(json!({"layout": bad}))), Err(Error::Invalid { .. })), "{bad}");
    }
    assert!(serde_json::from_value::<WorkflowPatch>(json!({"layout": {"s1": {"x": 1}}})).is_err());
    let edge = s.update_workflow(&w.id, patch(json!({"layout": {"s1": {"x": 100_000, "y": -100_000}}}))).unwrap();
    assert_eq!(edge.layout["s1"], NodePosition { x: 100_000.0, y: -100_000.0 });
    assert_eq!(edge.layout.len(), 1, "a layout replaces the old one");
    // NaN and infinity cannot come from JSON, but the check holds for a direct call.
    let direct = WorkflowPatch { layout: Some(Layout::from([("s1".to_owned(), NodePosition { x: f64::NAN, y: 0.0 })])), ..WorkflowPatch::default() };
    assert!(matches!(s.update_workflow(&w.id, direct), Err(Error::Invalid { .. })));
    // New steps without a new layout keep the positions of the nodes that remain and drop the others.
    s.update_workflow(&w.id, patch(json!({"layout": {"trigger": {"x": 1, "y": 2}, "s1": {"x": 3, "y": 4}, "s2": {"x": 5, "y": 6}}}))).unwrap();
    let fewer = s.update_workflow(&w.id, patch(json!({"steps": [{"id": "s2", "agentId": "", "prompt": ""}]}))).unwrap();
    assert_eq!(fewer.layout.keys().map(String::as_str).collect::<Vec<_>>(), ["s2", "trigger"]);
    assert_eq!(fewer.layout["s2"], NodePosition { x: 5.0, y: 6.0 });
}

#[test]
fn the_number_of_workflows_is_limited() {
    let (_d, s, _) = open();
    {
        let mut conn = s.lock();
        let tx = conn.transaction().unwrap();
        for _ in 0..workflows::MAX_WORKFLOWS {
            tx.execute("INSERT INTO workflows (id, name, trigger_kind, created_at, updated_at) VALUES (?1, 'w', 'manual', 1, 1)", [new_id()]).unwrap();
        }
        tx.commit().unwrap();
    }
    let err = s.create_workflow(new_workflow(json!({"name": "one more", "trigger": {"kind": "manual"}}))).unwrap_err();
    assert!(matches!(err, Error::Conflict { code: "limit_reached", .. }), "{err:?}");
    let id = s.list_workflows().unwrap()[0].id.clone();
    assert!(matches!(s.duplicate_workflow(&id), Err(Error::Conflict { code: "limit_reached", .. })));
}

#[test]
fn a_duplicate_is_off_has_no_history_and_keeps_steps_and_positions() {
    let (_d, s, _) = open();
    let a = agent(&s, "Kame");
    let w = s
        .create_workflow(new_workflow(json!({
            "name": "Brief", "trigger": {"kind": "schedule", "every": "Every day at 08:00"},
            "steps": [{"id": "s1", "agentId": a.id, "prompt": "Go"}],
            "layout": {"trigger": {"x": 0, "y": 0}, "s1": {"x": 296, "y": 32}}
        })))
        .unwrap();
    s.record_run(RunOwner::Workflow(&w.id), 1_000, 5, RunResult::Ok).unwrap();
    let copy = s.duplicate_workflow(&w.id).unwrap();
    assert_ne!(copy.id, w.id);
    assert_eq!((copy.name.as_str(), copy.enabled, copy.last_run_at), ("Brief copy", false, None));
    assert_eq!((copy.trigger.clone(), copy.steps.clone(), copy.layout.clone()), (w.trigger.clone(), w.steps.clone(), w.layout.clone()));
    assert!(s.workflow_history(&copy.id).unwrap().is_empty());
    assert_eq!(s.workflow_history(&w.id).unwrap().len(), 1, "the original keeps its history");
    // A long name is cut so the copy fits.
    let long = s.update_workflow(&w.id, patch(json!({"name": "n".repeat(200)}))).unwrap();
    assert_eq!(s.duplicate_workflow(&long.id).unwrap().name.chars().count(), 200);
    assert!(matches!(s.duplicate_workflow("00000000-0000-4000-8000-000000000000"), Err(Error::NotFound { .. })));
}

#[test]
fn run_records_are_listed_newest_first_and_set_the_last_run() {
    let (_d, s, log) = open();
    let w = workflow(&s, "w");
    assert!(s.workflow_history(&w.id).unwrap().is_empty());
    for n in 0..25_i64 {
        s.record_run(RunOwner::Workflow(&w.id), 1_000 + n, 10, if n == 24 { RunResult::Failed } else { RunResult::Ok }).unwrap();
    }
    let history = s.workflow_history(&w.id).unwrap();
    assert_eq!(history.len(), 20, "a history shows the last 20");
    assert_eq!((history[0].started_at, history[0].result), (1_024, RunResult::Failed));
    assert!(history.windows(2).all(|p| p[0].started_at > p[1].started_at));
    assert_eq!(s.get_workflow(&w.id).unwrap().last_run_at, Some(1_024));
    assert_eq!(serde_json::to_value(&history[0]).unwrap()["workflowId"], json!(w.id));
    assert!(matches!(s.workflow_history("00000000-0000-4000-8000-000000000000"), Err(Error::NotFound { .. })));
    assert!(matches!(s.record_run(RunOwner::Workflow("00000000-0000-4000-8000-000000000000"), 1, 1, RunResult::Ok), Err(Error::Db(_))));
    assert!(seen(&log).iter().any(|(c, k, _)| *c == Collection::Workflows && *k == ChangeKind::Updated));
    // Old records go when a workflow has more than 200.
    {
        let conn = s.lock();
        for n in 0..300_i64 {
            conn.execute("INSERT INTO automation_runs (id, workflow_id, started_at, duration_ms, result) VALUES (?1, ?2, ?3, 1, 'ok')", rusqlite::params![new_id(), w.id, 10_000 + n]).unwrap();
        }
    }
    s.record_run(RunOwner::Workflow(&w.id), 20_000, 1, RunResult::Ok).unwrap();
    assert_eq!(count(&s, "automation_runs"), 200);
    s.delete_workflow(&w.id).unwrap();
    assert_eq!(count(&s, "automation_runs"), 0, "records go with the workflow");
}

#[test]
fn a_weekly_review_slot_is_claimed_once_and_respects_pause() {
    let (_d, s, _) = open();
    let a = agent(&s, "Improver");
    let r = s.create_routine(serde_json::from_value(json!({
        "name": "Weekly improvement review", "schedule": "Every Mon at 09:00",
        "prompt": "Review", "agentId": a.id
    })).unwrap()).unwrap();
    let task = |at: i64| serde_json::from_value(json!({
        "title": "Review", "agentId": a.id,
        "labels": [format!("wf:{}", r.id), format!("review-slot:{at}")]
    })).unwrap();
    assert!(matches!(s.create_task(task(r.updated_at - 1)), Err(Error::Conflict { .. })));
    s.create_task(task(r.updated_at)).unwrap();
    assert!(matches!(s.create_task(task(r.updated_at)), Err(Error::Conflict { .. })));
    let paused = s.update_routine(&r.id, serde_json::from_value(json!({"paused": true})).unwrap()).unwrap();
    assert!(matches!(s.create_task(task(paused.updated_at)), Err(Error::Conflict { .. })));
}

#[test]
fn a_routine_round_trips_and_its_last_run_comes_from_records() {
    let (_d, s, _) = open();
    let a = agent(&s, "Moss");
    let r = s.create_routine(serde_json::from_value(json!({"name": " Inbox ", "schedule": "Every weekday at 08:30", "prompt": " Read mail ", "agentId": a.id})).unwrap()).unwrap();
    assert_eq!((r.name.as_str(), r.prompt.as_str(), r.paused, r.last_run_at, r.last_result, r.next_run_at.clone()), ("Inbox", "Read mail", false, None, None, None));
    assert_eq!(r.agent_id.as_deref(), Some(a.id.as_str()));
    let v = serde_json::to_value(&r).unwrap();
    assert_eq!((v["nextRunAt"].clone(), v["lastRunAt"].clone(), v["lastResult"].clone()), (json!(null), json!(null), json!(null)));
    let paused = s.update_routine(&r.id, serde_json::from_value(json!({"paused": true})).unwrap()).unwrap();
    assert!(paused.paused);
    let cleared = s.update_routine(&r.id, serde_json::from_value(json!({"agentId": null, "schedule": "Every day at 23:00"})).unwrap()).unwrap();
    assert_eq!((cleared.agent_id, cleared.schedule.as_str()), (None, "Every day at 23:00"));
    s.record_run(RunOwner::Routine(&r.id), 5_000, 7, RunResult::Failed).unwrap();
    let after = s.get_routine(&r.id).unwrap();
    assert_eq!((after.last_run_at, after.last_result), (Some(5_000), Some(RunResult::Failed)));
    for bad in [json!({"name": "", "schedule": "x", "prompt": "p"}), json!({"name": "n", "schedule": "a;b", "prompt": "p"}), json!({"name": "n", "schedule": "x", "prompt": "  "}), json!({"name": "n", "schedule": "x", "prompt": "p", "agentId": "nope"})] {
        assert!(matches!(s.create_routine(serde_json::from_value(bad).unwrap()), Err(Error::Invalid { .. })));
    }
    assert!(serde_json::from_value::<RoutinePatch>(json!({"lastRunAt": "x"})).is_err());
    assert!(serde_json::from_value::<RoutinePatch>(json!({"nextRunAt": "x"})).is_err());
    s.delete_routine(&r.id).unwrap();
    assert_eq!(count(&s, "automation_runs"), 0);
    assert!(matches!(s.get_routine(&r.id), Err(Error::NotFound { .. })));
}

#[test]
fn deleting_an_agent_keeps_steps_and_routines_and_clears_the_link() {
    let (_d, s, log) = open();
    let a = agent(&s, "Gone");
    let w = s.create_workflow(new_workflow(json!({"name": "w", "trigger": {"kind": "manual"}, "steps": [{"id": "s1", "agentId": a.id, "prompt": "p"}]}))).unwrap();
    let r = s.create_routine(serde_json::from_value(json!({"name": "r", "schedule": "x", "prompt": "p", "agentId": a.id})).unwrap()).unwrap();
    seen(&log);
    s.delete_agent(&a.id).unwrap();
    assert_eq!(s.get_workflow(&w.id).unwrap().steps[0].agent_id, "", "a step without an agent shows an empty id");
    assert_eq!(s.get_routine(&r.id).unwrap().agent_id, None);
    let changes = seen(&log);
    for collection in [Collection::Workflows, Collection::Routines] {
        assert!(changes.contains(&(collection, ChangeKind::Updated, false)), "{collection:?} gets a whole-collection notice");
    }
}

#[test]
fn no_error_repeats_a_title_or_a_prompt() {
    let (_d, s, _) = open();
    let secret = "my-private-prompt-text";
    let err = s.create_workflow(new_workflow(json!({"name": "w", "trigger": {"kind": "manual"}, "steps": [{"id": "bad id", "agentId": "", "prompt": secret}]}))).unwrap_err();
    assert!(!err.to_string().contains(secret));
    let err = s.create_routine(serde_json::from_value(json!({"name": secret, "schedule": "a;b", "prompt": secret})).unwrap()).unwrap_err();
    assert!(!err.to_string().contains(secret));
}

// ADR-114: steps as a graph.
fn grant_agent(s: &Store, name: &str, folders: bool) -> Agent {
    let a = s.create_agent(serde_json::from_value(json!({"name": name, "role": "Tester"})).unwrap()).unwrap();
    if !folders {
        return a;
    }
    s.update_agent(&a.id, serde_json::from_value(json!({"folderGrants": ["/tmp/orbit-test-folder"]})).unwrap()).unwrap()
}

fn step(id: &str, agent: &str, depends_on: Option<serde_json::Value>) -> serde_json::Value {
    match depends_on {
        Some(list) => json!({"id": id, "agentId": agent, "prompt": "p", "dependsOn": list}),
        None => json!({"id": id, "agentId": agent, "prompt": "p"}),
    }
}

#[test]
fn a_step_without_dependencies_keeps_no_field_and_a_list_round_trips() {
    let (_d, s, _) = open();
    let w = workflow(&s, "w");
    let saved = s
        .update_workflow(&w.id, patch(json!({"steps": [step("a", "", None), step("b", "", Some(json!(["a"]))), step("c", "", Some(json!([]))), step("d", "", Some(json!(["b", "c", "b"])))]})))
        .unwrap();
    assert_eq!(saved.steps[0].depends_on, None, "no list means the step before it");
    assert_eq!(saved.steps[1].depends_on, Some(vec!["a".to_owned()]));
    assert_eq!(saved.steps[2].depends_on, Some(vec![]), "an empty list means start at once");
    assert_eq!(saved.steps[3].depends_on, Some(vec!["b".to_owned(), "c".to_owned()]), "a repeated id is removed");
    let text = serde_json::to_value(&saved.steps[0]).unwrap();
    assert!(text.get("dependsOn").is_none(), "an absent list is not sent");
    assert_eq!(s.get_workflow(&w.id).unwrap().steps, saved.steps, "a reload gives the same steps");
    let copy = s.duplicate_workflow(&w.id).unwrap();
    assert_eq!(copy.steps, saved.steps, "a duplicate keeps the dependencies");
}

#[test]
fn bad_dependencies_are_refused_and_change_nothing() {
    let (_d, s, _) = open();
    let w = workflow(&s, "w");
    s.update_workflow(&w.id, patch(json!({"steps": [step("a", "", None), step("b", "", None)]}))).unwrap();
    let cases = [
        vec![step("a", "", Some(json!(["a"])))],
        vec![step("a", "", Some(json!(["nope"])))],
        vec![step("a", "", Some(json!(["b"]))), step("b", "", Some(json!(["a"])))],
        vec![step("a", "", Some(json!(["c"]))), step("b", "", Some(json!(["a"]))), step("c", "", Some(json!(["b"])))],
        vec![step("a", "", Some(json!(["a b"])))],
    ];
    for steps in cases {
        let err = s.update_workflow(&w.id, patch(json!({ "steps": steps }))).unwrap_err();
        assert!(matches!(err, Error::Invalid { .. }), "{err:?}");
    }
    let kept: Vec<_> = s.get_workflow(&w.id).unwrap().steps.iter().map(|x| x.id.clone()).collect();
    assert_eq!(kept, ["a", "b"], "a refused save changed nothing");
}

#[test]
fn steps_that_run_together_need_agents_without_folder_grants() {
    let (_d, s, _) = open();
    let w = workflow(&s, "w");
    let writer = grant_agent(&s, "Writer", true);
    let reader = grant_agent(&s, "Reader", false);
    let thinker = grant_agent(&s, "Thinker", false);
    // a -> (b, c) -> d. b and c run together.
    let diamond = |b: &str, c: &str| {
        json!({"steps": [
            step("a", &writer.id, Some(json!([]))),
            step("b", b, Some(json!(["a"]))),
            step("c", c, Some(json!(["a"]))),
            step("d", &writer.id, Some(json!(["b", "c"]))),
        ]})
    };
    // Two readers or thinkers may run together, even though the steps before and after them write.
    assert!(s.update_workflow(&w.id, patch(diamond(&reader.id, &thinker.id))).is_ok());
    // A writer next to a reader may not.
    assert_eq!(invalid_field(s.update_workflow(&w.id, patch(diamond(&writer.id, &reader.id))).unwrap_err()), "steps.dependsOn");
    assert_eq!(invalid_field(s.update_workflow(&w.id, patch(diamond(&reader.id, &writer.id))).unwrap_err()), "steps.dependsOn");
    // A draft step with no agent passes.
    assert!(s.update_workflow(&w.id, patch(diamond("", &reader.id))).is_ok());
    // A line of writers is fine: no step runs together with another.
    let line = json!({"steps": [step("a", &writer.id, None), step("b", &writer.id, None), step("c", &writer.id, None)]});
    assert!(s.update_workflow(&w.id, patch(line)).is_ok());
    // Two writers with no path between them are refused on create as well.
    let created = s.create_workflow(new_workflow(json!({"name": "x", "trigger": {"kind": "manual"}, "steps": [step("a", &writer.id, Some(json!([]))), step("b", &writer.id, Some(json!([])))]})));
    assert_eq!(invalid_field(created.unwrap_err()), "steps.dependsOn");
}

#[test]
fn a_schema_20_file_moves_to_schema_24_and_old_steps_keep_their_order() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    let id = "11111111-1111-4111-8111-111111111111";
    {
        // The current code writes the new column, so a schema 20 file is filled with plain SQL.
        let s = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..20]).unwrap();
        assert_eq!(s.schema_version().unwrap(), 20);
        let conn = s.lock();
        conn.execute("INSERT INTO workflows (id, name, trigger_kind, created_at, updated_at) VALUES (?1, 'old', 'manual', 1, 1)", [id]).unwrap();
        for (position, step) in ["a", "b"].iter().enumerate() {
            conn.execute("INSERT INTO workflow_steps (workflow_id, step_id, position, prompt) VALUES (?1, ?2, ?3, 'p')", rusqlite::params![id, step, position as i64]).unwrap();
        }
    }
    let s = Store::open(dir.path(), noop).unwrap();
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    let w = s.get_workflow(id).unwrap();
    assert_eq!(w.steps.len(), 2);
    assert!(w.steps.iter().all(|x| x.depends_on.is_none()), "an old step waits for the step before it");
}

// The owner's store may hold versions 21 and 22 from work that this build does not know. Then only 23 is applied, and nothing else is touched.
#[test]
fn a_file_at_schema_22_from_other_work_takes_the_schemas_after_22_only() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    let id = "22222222-2222-4222-8222-222222222222";
    {
        let s = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..20]).unwrap();
        let conn = s.lock();
        // Versions 21 and 22 as another build recorded them, with a table of their own.
        conn.execute_batch("CREATE TABLE rag_embeddings (node_id TEXT PRIMARY KEY) STRICT; INSERT INTO schema_migrations (version, applied_at) VALUES (21, 1), (22, 1);").unwrap();
        conn.execute("INSERT INTO workflows (id, name, trigger_kind, created_at, updated_at) VALUES (?1, 'kept', 'manual', 1, 1)", [id]).unwrap();
        conn.execute("INSERT INTO workflow_steps (workflow_id, step_id, position, prompt) VALUES (?1, 'a', 0, 'p')", [id]).unwrap();
    }
    let s = Store::open(dir.path(), noop).unwrap();
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    let w = s.get_workflow(id).unwrap();
    assert_eq!(w.steps.len(), 1);
    assert!(w.steps[0].depends_on.is_none());
    assert_eq!(count(&s, "rag_embeddings"), 0, "the table of the other work is still there");
    assert!(dir.path().join("orbit.sqlite.pre-v22").exists(), "a backup of the schema 22 file was made first");
}
