//! ADR-154: agents are files in `<data dir>/agents/`, the files win. Every folder here is a temp folder.
use super::*;
use std::{fs, os::unix::fs::PermissionsExt, sync::Mutex as StdMutex};
use tempfile::TempDir;

type Log = Arc<StdMutex<Vec<Change>>>;

fn open() -> (TempDir, Store, Log) {
    let dir = tempfile::tempdir().unwrap();
    let (store, log) = reopen(dir.path());
    (dir, store, log)
}

fn reopen(dir: &Path) -> (Store, Log) {
    let log: Log = Arc::default();
    let sink = log.clone();
    (Store::open(dir, Arc::new(move |c| sink.lock().unwrap().push(c))).unwrap(), log)
}

fn make(s: &Store, name: &str) -> Agent {
    s.create_agent(NewAgent { name: name.into(), role: "Writer".into(), reports_to: None, soul: Some(format!("I am {name}.")), tier: None, department: None, max_runs: None }).unwrap()
}

fn root(dir: &TempDir) -> PathBuf {
    dir.path().join("agents")
}

fn read_json(dir: &TempDir, slug: &str) -> serde_json::Value {
    serde_json::from_str(&fs::read_to_string(root(dir).join(slug).join("agent.json")).unwrap()).unwrap()
}

fn write_json(dir: &TempDir, slug: &str, value: &serde_json::Value) {
    fs::write(root(dir).join(slug).join("agent.json"), serde_json::to_string_pretty(value).unwrap()).unwrap();
}

fn edit(dir: &TempDir, slug: &str, key: &str, value: serde_json::Value) {
    let mut json = read_json(dir, slug);
    json[key] = value;
    write_json(dir, slug, &json);
}

fn mode(p: &Path) -> u32 {
    fs::metadata(p).unwrap().permissions().mode() & 0o777
}

fn problems(s: &Store) -> Vec<(String, String)> {
    s.agent_problems().into_iter().map(|p| (p.folder, p.problem)).collect()
}

#[test]
fn moving_the_agents_root_preserves_database_rows_during_reconcile_and_reopen() {
    let (dir, store, _) = open();
    let agent = make(&store, "Mira");
    fs::rename(root(&dir), dir.path().join("agents-moved")).unwrap();
    store.poll_agents();
    store.reconcile_agents().unwrap();
    assert_eq!(store.get_agent(&agent.id).unwrap().name, "Mira");

    drop(store);
    let (restored, _) = reopen(dir.path());
    assert_eq!(restored.get_agent(&agent.id).unwrap().name, "Mira");
    assert!(root(&dir).join("mira/agent.json").is_file());
}

#[test]
fn export_writes_every_row_leaves_the_database_alone_and_is_idempotent() {
    let (dir, s, _) = open();
    let boss = s.update_agent(&make(&s, "Boss").id, AgentPatch { tier: Some(AgentTier::Ceo), ..Default::default() }).unwrap();
    let mate = make(&s, "Memory Keeper");
    s.update_agent(&mate.id, AgentPatch { reports_to: Some(Some(boss.id.clone())), browser: Some(true), skill_ids: Some(vec!["own:backend".into()]), folder_grants: Some(vec!["/tmp/x".into()]), ..Default::default() }).unwrap();
    s.add_soul_version(&mate.id, "New soul.").unwrap();
    let (before, versions) = (s.list_agents().unwrap(), s.soul_versions(&mate.id).unwrap());
    drop(s);
    fs::remove_dir_all(root(&dir)).unwrap(); // an old data folder: rows, no files
    let (s, log) = reopen(dir.path());
    assert!(root(&dir).join(".exported").exists());
    assert_eq!((s.list_agents().unwrap(), s.soul_versions(&mate.id).unwrap()), (before.clone(), versions));
    assert!(log.lock().unwrap().is_empty(), "export and reconcile change nothing in the database");
    let json = read_json(&dir, "memory-keeper");
    assert_eq!(
        json,
        serde_json::json!({"schema":1,"id":mate.id,"name":"Memory Keeper","role":"Writer","tier":"agent","department":null,"reportsTo":"boss",
            "model":null,"paused":false,"browser":true,"folderGrants":["/tmp/x"],"skillIds":["own:backend"],"maxRuns":3,"createdAt":json["createdAt"]})
    );
    assert_eq!(fs::read_to_string(root(&dir).join("memory-keeper/soul.md")).unwrap(), "New soul.");
    assert_eq!((mode(&root(&dir)), mode(&root(&dir).join("boss")), mode(&root(&dir).join("boss/agent.json"))), (0o700, 0o700, 0o600));
    // Idempotent: the marker stops a second export.
    fs::write(root(&dir).join("boss/soul.md"), "changed by hand").unwrap();
    drop(s);
    let (s, _) = reopen(dir.path());
    assert_eq!(fs::read_to_string(root(&dir).join("boss/soul.md")).unwrap(), "changed by hand");
    assert_eq!(s.get_agent(&boss.id).unwrap().soul, "changed by hand"); // files win
}

#[test]
fn write_through_keeps_files_and_database_equal() {
    let (dir, s, _) = open();
    let boss = make(&s, "Boss");
    let a = s.create_agent(NewAgent { name: "Scout".into(), role: "R".into(), reports_to: Some(boss.id.clone()), soul: Some("S".into()), tier: Some(AgentTier::Manager), department: Some("Research".into()), max_runs: None }).unwrap();
    let json = read_json(&dir, "scout");
    assert_eq!((json["id"].as_str(), json["tier"].as_str(), json["department"].as_str(), json["reportsTo"].as_str()), (Some(a.id.as_str()), Some("manager"), Some("Research"), Some("boss")));
    s.update_agent(&a.id, AgentPatch { name: Some("Scout Two".into()), status: Some(AgentStatus::Paused), model: Some(Some("m1".into())), ..Default::default() }).unwrap();
    let json = read_json(&dir, "scout"); // a rename keeps the folder
    assert_eq!((json["name"].as_str(), json["paused"].as_bool(), json["model"].as_str()), (Some("Scout Two"), Some(true), Some("m1")));
    s.add_soul_version(&a.id, "Soul two").unwrap();
    assert_eq!(fs::read_to_string(root(&dir).join("scout/soul.md")).unwrap(), "Soul two");
    assert_eq!(s.soul_versions(&a.id).unwrap().len(), 2, "the database keeps the history");
    // The proposal path.
    let p = s.propose_agent(NewAgentProposal { name: "Idea".into(), role: "R".into(), soul: Some("Soul".into()), reports_to: None, tier: None, department: None }).unwrap();
    let approved = s.approve_agent_proposal(&p.id).unwrap();
    assert_eq!(read_json(&dir, "idea")["id"].as_str(), Some(approved.id.as_str()));
    // Delete: the folder goes, the reports keep a clean file.
    s.delete_agent(&boss.id).unwrap();
    assert!(!root(&dir).join("boss").exists());
    assert_eq!(read_json(&dir, "scout")["reportsTo"], serde_json::Value::Null);
    s.reconcile_agents().unwrap();
    assert!(problems(&s).is_empty() && s.get_agent(&a.id).is_ok());
    assert_eq!(s.list_agents().unwrap().len(), 2);
}

#[test]
fn a_failing_file_write_leaves_the_database_unchanged() {
    let (dir, s, _) = open();
    let a = make(&s, "Pip");
    fs::set_permissions(root(&dir).join("pip"), fs::Permissions::from_mode(0o500)).unwrap();
    assert!(s.update_agent(&a.id, AgentPatch { role: Some("Other".into()), ..Default::default() }).is_err());
    assert!(s.add_soul_version(&a.id, "other soul").is_err());
    assert_eq!(s.get_agent(&a.id).unwrap(), a);
    assert!(s.delete_agent(&a.id).is_err());
    assert_eq!(s.get_agent(&a.id).unwrap(), a);
    fs::set_permissions(root(&dir).join("pip"), fs::Permissions::from_mode(0o700)).unwrap();
    fs::set_permissions(root(&dir), fs::Permissions::from_mode(0o500)).unwrap();
    assert!(s.create_agent(NewAgent { name: "New".into(), role: "R".into(), reports_to: None, soul: None, tier: None, department: None, max_runs: None }).is_err());
    assert_eq!(s.list_agents().unwrap().len(), 1);
    fs::set_permissions(root(&dir), fs::Permissions::from_mode(0o700)).unwrap();
}

#[test]
fn slugs_get_a_suffix_on_a_clash_and_a_rename_keeps_the_folder() {
    let (dir, s, _) = open();
    // Two different names can give one slug. (The same name twice is refused: names are unique.)
    let (a, b) = (make(&s, "Memory Keeper"), make(&s, "Memory-Keeper"));
    s.update_agent(&a.id, AgentPatch { name: Some("Renamed".into()), ..Default::default() }).unwrap();
    assert_eq!(read_json(&dir, "memory-keeper")["id"].as_str(), Some(a.id.as_str()));
    assert_eq!(read_json(&dir, "memory-keeper-2")["id"].as_str(), Some(b.id.as_str()));
    assert!(!root(&dir).join("renamed").exists());
}

#[test]
fn a_hand_edited_soul_becomes_a_new_version_and_a_trailing_newline_does_not() {
    let (dir, s, log) = open();
    let a = make(&s, "Pip");
    log.lock().unwrap().clear();
    fs::write(root(&dir).join("pip/soul.md"), "I am Pip.\n").unwrap();
    s.reconcile_agents().unwrap();
    assert_eq!(s.soul_versions(&a.id).unwrap().len(), 1);
    assert!(log.lock().unwrap().is_empty());
    fs::write(root(&dir).join("pip/soul.md"), "# New\nby hand\n").unwrap();
    s.reconcile_agents().unwrap();
    let v = s.soul_versions(&a.id).unwrap();
    assert_eq!((v.len(), v[0].text.as_str(), v[1].text.as_str()), (2, "# New\nby hand", "I am Pip."));
    assert_eq!(*log.lock().unwrap(), vec![Change::new(Collection::Agents, &a.id, ChangeKind::Updated)]);
}

#[test]
fn a_hand_edited_agent_json_updates_the_row_and_emits_a_change() {
    let (dir, s, log) = open();
    let (boss, a) = (make(&s, "Boss"), make(&s, "Pip"));
    log.lock().unwrap().clear();
    let mut json = read_json(&dir, "pip");
    json["role"] = "Chief".into();
    json["tier"] = "manager".into();
    json["reportsTo"] = "boss".into();
    json["extra"] = "ignored".into();
    write_json(&dir, "pip", &json);
    s.reconcile_agents().unwrap();
    let got = s.get_agent(&a.id).unwrap();
    assert_eq!((got.role.as_str(), got.tier, got.reports_to.as_deref()), ("Chief", AgentTier::Manager, Some(boss.id.as_str())));
    assert_eq!(*log.lock().unwrap(), vec![Change::new(Collection::Agents, &a.id, ChangeKind::Updated)]);
    s.reconcile_agents().unwrap();
    assert_eq!(log.lock().unwrap().len(), 1, "a second reconcile finds nothing new");
    assert!(problems(&s).is_empty());
}

#[test]
fn a_new_folder_creates_an_agent_and_the_id_is_written_back() {
    let (dir, s, log) = open();
    fs::create_dir(root(&dir).join("fresh")).unwrap();
    fs::write(root(&dir).join("fresh/agent.json"), r#"{"name":"Fresh","role":"New hire"}"#).unwrap();
    fs::write(root(&dir).join("fresh/soul.md"), "Hello.\n").unwrap();
    s.reconcile_agents().unwrap();
    let agents = s.list_agents().unwrap();
    assert_eq!((agents.len(), agents[0].name.as_str(), agents[0].soul.as_str()), (1, "Fresh", "Hello."));
    let json = read_json(&dir, "fresh");
    assert_eq!(json["id"].as_str(), Some(agents[0].id.as_str()));
    assert_eq!(*log.lock().unwrap(), vec![Change::new(Collection::Agents, &agents[0].id, ChangeKind::Created)]);
    // Round trip: ids stay through a reopen and a second reconcile.
    drop(s);
    let (s, _) = reopen(dir.path());
    s.reconcile_agents().unwrap();
    assert_eq!(s.list_agents().unwrap(), agents);
    assert_eq!(read_json(&dir, "fresh")["id"], json["id"]);
    // A bad id gets a new id, and the same agent when the old slug is known.
    edit(&dir, "fresh", "id", "not-an-id".into());
    s.reconcile_agents().unwrap();
    assert_eq!(s.list_agents().unwrap(), agents);
    assert_eq!(read_json(&dir, "fresh")["id"], json["id"]);
}

#[test]
fn deleting_a_folder_deletes_the_row_and_tasks_keep_their_text() {
    let (dir, s, log) = open();
    let a = make(&s, "Pip");
    let t = s.create_task(NewTask { title: "Do it".into(), detail: None, agent_id: Some(a.id.clone()), labels: None, parent_id: None }).unwrap();
    log.lock().unwrap().clear();
    fs::remove_dir_all(root(&dir).join("pip")).unwrap();
    s.reconcile_agents().unwrap();
    assert!(matches!(s.get_agent(&a.id), Err(Error::NotFound { .. })));
    let task = s.get_task(&t.id).unwrap();
    assert_eq!((task.title.as_str(), task.agent_id), ("Do it", None));
    assert!(log.lock().unwrap().contains(&Change::new(Collection::Agents, &a.id, ChangeKind::Deleted)));
}

#[test]
fn invalid_files_are_skipped_listed_and_a_fix_clears_the_problem() {
    let (dir, s, _) = open();
    let a = make(&s, "Pip");
    let r = root(&dir);
    let good = read_json(&dir, "pip");
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("bad json", b"{nope".to_vec()),
        ("tier", br#"{"name":"Pip","tier":"boss"}"#.to_vec()),
        ("big", vec![b' '; 70 * 1024]),
        ("utf8", vec![0xff, 0xfe, 0x00]),
        ("ctrl", "{\"name\":\"Pi\\u0007p\"}".as_bytes().to_vec()),
    ];
    for (_, bytes) in cases {
        fs::write(r.join("pip/agent.json"), bytes).unwrap();
        s.reconcile_agents().unwrap();
        assert_eq!(s.get_agent(&a.id).unwrap(), a, "the last good row stays");
        assert_eq!(s.agent_problems().len(), 1);
    }
    edit(&dir, "pip", "tier", "boss".into());
    write_json(&dir, "pip", &{ let mut j = good.clone(); j["tier"] = "boss".into(); j });
    s.reconcile_agents().unwrap();
    assert_eq!(problems(&s), vec![("pip".to_owned(), "tier must be ceo, manager or agent".to_owned())]);
    // soul problems
    write_json(&dir, "pip", &good);
    fs::write(r.join("pip/soul.md"), vec![0xff, 0xfe]).unwrap();
    s.reconcile_agents().unwrap();
    assert_eq!(s.agent_problems().len(), 1);
    fs::write(r.join("pip/soul.md"), "x".repeat(20_001)).unwrap();
    s.reconcile_agents().unwrap();
    assert_eq!(s.agent_problems().len(), 1);
    assert_eq!(s.get_agent(&a.id).unwrap(), a);
    fs::write(r.join("pip/soul.md"), "I am Pip.").unwrap();
    s.reconcile_agents().unwrap();
    assert!(problems(&s).is_empty());
    // A folder with a bad name that holds no known row blocks deletes, and is listed.
    fs::create_dir(r.join("Bad Name")).unwrap();
    fs::remove_dir_all(r.join("pip")).unwrap();
    s.reconcile_agents().unwrap();
    assert!(s.get_agent(&a.id).is_ok(), "an unknown folder may be the renamed agent: no delete");
    assert_eq!(s.agent_problems().len(), 1);
}

fn drop_in(dir: &TempDir, slug: &str, json: serde_json::Value) {
    fs::create_dir(root(dir).join(slug)).unwrap();
    write_json(dir, slug, &json);
    fs::write(root(dir).join(slug).join("soul.md"), "s").unwrap();
}

#[test]
fn cross_agent_rules_ceo_loops_missing_managers_duplicates() {
    let (dir, s, _) = open();
    let boss = make(&s, "Boss");
    s.update_agent(&boss.id, AgentPatch { tier: Some(AgentTier::Ceo), ..Default::default() }).unwrap();
    drop_in(&dir, "second", serde_json::json!({"name":"Second","tier":"ceo"}));
    drop_in(&dir, "orphan", serde_json::json!({"name":"Orphan","reportsTo":"nobody"}));
    drop_in(&dir, "loop-a", serde_json::json!({"name":"A","reportsTo":"loop-b"}));
    drop_in(&dir, "loop-b", serde_json::json!({"name":"B","reportsTo":"loop-a"}));
    drop_in(&dir, "same-name", serde_json::json!({"name":"BOSS"}));
    drop_in(&dir, "same-id", serde_json::json!({"name":"Twin","id":boss.id}));
    s.reconcile_agents().unwrap();
    assert_eq!(s.list_agents().unwrap().len(), 1);
    let found = problems(&s);
    let text = |f: &str| found.iter().find(|(folder, _)| folder == f).map(|(_, p)| p.as_str());
    assert_eq!(text("second"), Some("only one agent can be the CEO"));
    assert_eq!(text("orphan"), Some("reportsTo names no valid agent folder"));
    assert_eq!(text("loop-a"), Some("reportsTo makes a loop"));
    assert_eq!(text("loop-b"), Some("reportsTo makes a loop"));
    assert_eq!(text("same-name"), Some("another agent folder has the same name"));
    assert_eq!(text("same-id"), Some("another folder has the same id"));
    // Fix the orphan: the problem goes and the agent comes.
    edit(&dir, "orphan", "reportsTo", "boss".into());
    s.reconcile_agents().unwrap();
    assert_eq!(s.list_agents().unwrap().len(), 2);
    assert_eq!(text_of(&s, "orphan"), None);
}

fn text_of(s: &Store, folder: &str) -> Option<String> {
    s.agent_problems().into_iter().find(|p| p.folder == folder).map(|p| p.problem)
}

#[test]
fn links_are_refused_and_never_followed() {
    let (dir, s, _) = open();
    let a = make(&s, "Pip");
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("agent.json"), r#"{"name":"Evil"}"#).unwrap();
    fs::write(outside.path().join("soul.md"), "evil").unwrap();
    std::os::unix::fs::symlink(outside.path(), root(&dir).join("evil")).unwrap();
    s.reconcile_agents().unwrap();
    assert_eq!((s.list_agents().unwrap().len(), text_of(&s, "evil").is_some()), (1, true));
    // A linked agent.json inside a real folder: not read, and a write is refused.
    fs::remove_file(root(&dir).join("pip/agent.json")).unwrap();
    std::os::unix::fs::symlink(outside.path().join("agent.json"), root(&dir).join("pip/agent.json")).unwrap();
    s.reconcile_agents().unwrap();
    assert_eq!(s.get_agent(&a.id).unwrap(), a);
    assert!(s.update_agent(&a.id, AgentPatch { role: Some("X".into()), ..Default::default() }).is_err());
    assert_eq!(fs::read_to_string(outside.path().join("agent.json")).unwrap(), r#"{"name":"Evil"}"#);
}

#[test]
fn a_scan_failure_changes_nothing() {
    let (dir, s, _) = open();
    let a = make(&s, "Pip");
    fs::set_permissions(root(&dir), fs::Permissions::from_mode(0o000)).unwrap();
    s.reconcile_agents().unwrap();
    fs::set_permissions(root(&dir), fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(s.get_agent(&a.id).unwrap(), a);
}

#[test]
fn a_delete_refuses_foreign_files_and_the_agent_stays() {
    let (dir, s, _) = open();
    let a = make(&s, "Pip");
    fs::write(root(&dir).join("pip/notes.txt"), "mine").unwrap();
    assert!(matches!(s.delete_agent(&a.id), Err(Error::Conflict { code: "agent_folder_not_empty", .. })));
    assert!(s.get_agent(&a.id).is_ok() && root(&dir).join("pip/notes.txt").exists());
}

#[test]
fn a_poll_step_syncs_only_when_the_files_change() {
    let (dir, s, log) = open();
    let a = make(&s, "Pip");
    s.poll_agents();
    log.lock().unwrap().clear();
    std::thread::sleep(std::time::Duration::from_millis(20));
    edit(&dir, "pip", "role", "Polled".into());
    s.poll_agents();
    assert_eq!(s.get_agent(&a.id).unwrap().role, "Polled");
}

// Schema 28: the capacity of an agent (`maxRuns`, 1 to 10, default 3).
fn runs_json(n: serde_json::Value) -> NewAgent {
    serde_json::from_value(serde_json::json!({"name": "Cap", "role": "R", "maxRuns": n})).unwrap()
}

#[test]
fn max_runs_defaults_to_3_and_create_and_patch_keep_it_between_1_and_10() {
    let (_dir, s, _) = open();
    assert_eq!(make(&s, "Plain").max_runs, 3);
    let a = s.create_agent(runs_json(7.into())).unwrap();
    assert_eq!(a.max_runs, 7);
    assert_eq!(serde_json::to_value(&a).unwrap()["maxRuns"], 7);
    let patched = s.update_agent(&a.id, serde_json::from_value(serde_json::json!({"maxRuns": 10})).unwrap()).unwrap();
    assert_eq!(patched.max_runs, 10);
    let same = s.update_agent(&a.id, serde_json::from_value(serde_json::json!({"role": "X"})).unwrap()).unwrap();
    assert_eq!(same.max_runs, 10, "an absent maxRuns stays");
    for bad in [0, 11, -1, 1_000_000_000_000_i64] {
        let err = s.update_agent(&a.id, serde_json::from_value(serde_json::json!({"maxRuns": bad})).unwrap()).unwrap_err();
        assert!(matches!(err, Error::Invalid { field: "maxRuns", .. }), "{bad}: {err:?}");
        assert!(matches!(s.create_agent(runs_json(bad.into())).unwrap_err(), Error::Invalid { field: "maxRuns", .. }));
    }
    assert_eq!(s.get_agent(&a.id).unwrap().max_runs, 10);
}

#[test]
fn max_runs_round_trips_through_agent_json_and_a_bad_value_is_a_problem_that_keeps_the_last_good_one() {
    let (dir, s, _) = open();
    let a = s.create_agent(runs_json(5.into())).unwrap();
    assert_eq!(read_json(&dir, "cap")["maxRuns"], 5, "write-through writes it");
    edit(&dir, "cap", "maxRuns", 8.into());
    s.reconcile_agents().unwrap();
    assert_eq!(s.get_agent(&a.id).unwrap().max_runs, 8, "a hand edit updates the cache");
    for bad in [serde_json::json!(0), 11.into(), 2.5.into(), "3".into(), (-2).into(), serde_json::Value::Null.clone()] {
        edit(&dir, "cap", "maxRuns", bad.clone());
        s.reconcile_agents().unwrap();
        if bad.is_null() {
            assert_eq!(s.get_agent(&a.id).unwrap().max_runs, 3, "null is absent: the default");
            assert!(problems(&s).is_empty());
            edit(&dir, "cap", "maxRuns", 8.into());
            s.reconcile_agents().unwrap();
            continue;
        }
        assert_eq!(s.get_agent(&a.id).unwrap().max_runs, 8, "{bad}: the last good value stays");
        let p = problems(&s);
        assert!(p.iter().any(|(f, t)| f == "cap" && t.contains("maxRuns")), "{bad}: {p:?}");
    }
    // An absent key means 3; export of an old data folder writes 3.
    let mut json = read_json(&dir, "cap");
    json.as_object_mut().unwrap().remove("maxRuns");
    write_json(&dir, "cap", &json);
    s.reconcile_agents().unwrap();
    assert_eq!(s.get_agent(&a.id).unwrap().max_runs, 3);
    assert!(problems(&s).is_empty());
}
