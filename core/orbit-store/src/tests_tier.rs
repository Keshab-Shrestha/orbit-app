use super::*;
use std::sync::Arc;

fn open() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
    (dir, s)
}

/// An agent in a file older than schema 26: plain SQL, because the current code writes the tier column.
pub(crate) fn old_agent(s: &Store, name: &str) -> Agent {
    let id = new_id();
    let conn = s.lock();
    conn.execute("INSERT INTO agents (id, name, role, kit, created_at, updated_at) VALUES (?1, ?2, 'Tester', 'think', 1, 1)", rusqlite::params![id, name]).unwrap();
    conn.execute("INSERT INTO agent_souls (agent_id, version, personality, how_it_works, rules, lessons, saved_at) VALUES (?1, 1, '', '', '', '', 1)", [&id]).unwrap();
    Agent {
        id,
        name: name.into(),
        role: "Tester".into(),
        status: AgentStatus::Idle,
        model: None,
        reports_to: None,
        tier: AgentTier::Agent,
        department: None,
        soul_version: 1,
        soul: String::new(),
        browser: false,
        folder_grants: vec![],
        skill_ids: vec![],
        max_runs: 3,
        created_by: crate::AgentOrigin::Owner,
    }
}

fn make(s: &Store, name: &str) -> Agent {
    s.create_agent(serde_json::from_value(serde_json::json!({"name": name, "role": "r"})).unwrap()).unwrap()
}

fn patch(v: serde_json::Value) -> AgentPatch {
    serde_json::from_value(v).unwrap()
}

#[test]
fn a_new_agent_is_tier_agent_without_department() {
    let (_d, s) = open();
    let a = make(&s, "A");
    assert_eq!((a.tier, a.department.clone()), (AgentTier::Agent, None));
    let j = serde_json::to_value(&a).unwrap();
    assert_eq!((j["tier"].as_str(), j["department"].is_null()), (Some("agent"), true));
}

#[test]
fn tier_and_department_set_trim_and_clear() {
    let (_d, s) = open();
    let a = make(&s, "A");
    let a = s.update_agent(&a.id, patch(serde_json::json!({"tier": "manager", "department": "  Security "}))).unwrap();
    assert_eq!((a.tier, a.department.as_deref()), (AgentTier::Manager, Some("Security")));
    let a = s.update_agent(&a.id, patch(serde_json::json!({"role": "x"}))).unwrap();
    assert_eq!(a.department.as_deref(), Some("Security"), "an absent field stays");
    let a = s.update_agent(&a.id, patch(serde_json::json!({"department": null}))).unwrap();
    assert_eq!(a.department, None);
    let a = s.update_agent(&a.id, patch(serde_json::json!({"department": "Q"}))).unwrap();
    let a = s.update_agent(&a.id, patch(serde_json::json!({"department": "  "}))).unwrap();
    assert_eq!(a.department, None, "an empty text clears");
}

#[test]
fn a_second_ceo_is_refused_and_nothing_changes() {
    let (_d, s) = open();
    let (a, b) = (make(&s, "A"), make(&s, "B"));
    s.update_agent(&a.id, patch(serde_json::json!({"tier": "ceo"}))).unwrap();
    s.update_agent(&a.id, patch(serde_json::json!({"tier": "ceo", "role": "again"}))).unwrap(); // the CEO may repeat
    let err = s.update_agent(&b.id, patch(serde_json::json!({"tier": "ceo", "role": "new", "department": "X"}))).unwrap_err();
    assert!(matches!(err, Error::Conflict { code: "ceo_exists", .. }), "{err:?}");
    assert_eq!(s.get_agent(&b.id).unwrap(), b);
    let create = serde_json::from_value(serde_json::json!({"name": "C", "role": "r", "tier": "ceo"})).unwrap();
    assert!(matches!(s.create_agent(create).unwrap_err(), Error::Conflict { code: "ceo_exists", .. }));
    assert_eq!(s.list_agents().unwrap().len(), 2);
    s.update_agent(&a.id, patch(serde_json::json!({"tier": "manager"}))).unwrap();
    s.update_agent(&b.id, patch(serde_json::json!({"tier": "ceo"}))).unwrap();
}

#[test]
fn a_bad_tier_or_department_is_refused() {
    let (_d, s) = open();
    let a = make(&s, "A");
    assert!(serde_json::from_value::<AgentPatch>(serde_json::json!({"tier": "boss"})).is_err());
    let long = "x".repeat(41);
    assert!(matches!(s.update_agent(&a.id, patch(serde_json::json!({"department": long}))).unwrap_err(), Error::Invalid { .. }));
    let create = serde_json::from_value(serde_json::json!({"name": "C", "role": "r", "department": "a\nb"})).unwrap();
    assert!(matches!(s.create_agent(create).unwrap_err(), Error::Invalid { .. }));
    assert_eq!(s.get_agent(&a.id).unwrap(), a);
}

#[test]
fn a_patch_with_a_loop_changes_nothing() {
    let (_d, s) = open();
    let (a, b) = (make(&s, "A"), make(&s, "B"));
    s.update_agent(&b.id, patch(serde_json::json!({"reportsTo": a.id}))).unwrap();
    let before = s.get_agent(&a.id).unwrap();
    let err = s.update_agent(&a.id, patch(serde_json::json!({"reportsTo": b.id, "tier": "manager", "department": "Ops"}))).unwrap_err();
    assert!(matches!(err, Error::Conflict { code: "manager_loop", .. }));
    assert_eq!(s.get_agent(&a.id).unwrap(), before);
    let ok = s.update_agent(&b.id, patch(serde_json::json!({"tier": "manager", "department": "Security", "reportsTo": a.id}))).unwrap();
    assert_eq!((ok.tier, ok.department.as_deref(), ok.reports_to.as_deref()), (AgentTier::Manager, Some("Security"), Some(a.id.as_str())));
}

#[test]
fn a_schema_25_file_moves_to_26_and_every_agent_is_tier_agent() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    {
        let v25 = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..25]).unwrap();
        assert_eq!(v25.schema_version().unwrap(), 25);
        old_agent(&v25, "A");
        old_agent(&v25, "B");
    }
    let s = Store::open(dir.path(), noop).unwrap();
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    let list = s.list_agents().unwrap();
    assert_eq!(list.len(), 2);
    assert!(list.iter().all(|a| a.tier == AgentTier::Agent && a.department.is_none()));
    assert!(dir.path().join(format!("{DB_FILE}.pre-v25")).exists());
}

#[test]
fn a_schema_26_file_moves_to_27_and_the_soul_sections_become_one_text() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    let (full, partial, ceo);
    {
        let v26 = Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..26]).unwrap();
        let mk = |name: &str, tier: &str, dept: Option<&str>, p: &str, h: &str, r: &str, l: &str| {
            let id = new_id();
            let conn = v26.lock();
            conn.execute("INSERT INTO agents (id, name, role, kit, tier, department, created_at, updated_at) VALUES (?1, ?2, 'T', 'folders', ?3, ?4, 1, 1)", rusqlite::params![id, name, tier, dept]).unwrap();
            conn.execute("INSERT INTO agent_souls (agent_id, version, personality, how_it_works, rules, lessons, saved_at) VALUES (?1, 1, ?2, ?3, ?4, ?5, 1)", rusqlite::params![id, p, h, r, l]).unwrap();
            id
        };
        full = mk("Full", "manager", Some("Ops"), "Calm.", "Plans first.", "Cite.", "Ask early.");
        partial = mk("Partial", "agent", None, "Warm.", "", "", "");
        ceo = mk("Chief", "ceo", None, "", "", "", "");
    }
    let s = Store::open(dir.path(), noop).unwrap();
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    assert!(dir.path().join(format!("{DB_FILE}.pre-v26")).exists());
    let f = s.get_agent(&full).unwrap();
    assert_eq!(f.soul, "## Personality\nCalm.\n\n## How it works\nPlans first.\n\n## Rules\nCite.\n\n## Lessons\nAsk early.");
    assert_eq!((f.tier, f.department.as_deref(), f.soul_version), (AgentTier::Manager, Some("Ops"), 1));
    assert_eq!(s.get_agent(&partial).unwrap().soul, "## Personality\nWarm.");
    assert_eq!(s.get_agent(&ceo).unwrap().soul, "");
    assert_eq!(s.get_agent(&ceo).unwrap().tier, AgentTier::Ceo);
    // The CEO rule still holds, and the soul is still append-only.
    assert!(matches!(s.update_agent(&partial, patch(serde_json::json!({"tier": "ceo"}))).unwrap_err(), Error::Conflict { code: "ceo_exists", .. }));
    assert!(s.lock().execute("UPDATE agent_souls SET body = 'x'", []).unwrap_err().to_string().contains("append-only"));
    assert_eq!(s.add_soul_version(&partial, "New text.\n\n").unwrap().text, "New text.");
}

#[test]
fn agent_names_are_unique_ignoring_case_and_spaces() {
    let (_dir, s) = open();
    let friday = make(&s, "Friday");
    let err = s.create_agent(serde_json::from_value(serde_json::json!({"name": " friday ", "role": "r"})).unwrap()).unwrap_err();
    assert!(err.to_string().contains("already named"), "{err}");
    let scout = make(&s, "Scout");
    assert!(s.update_agent(&scout.id, patch(serde_json::json!({"name": "FRIDAY"}))).is_err(), "a rename onto another name is refused");
    assert!(s.update_agent(&friday.id, patch(serde_json::json!({"name": "FRIDAY"}))).is_ok(), "an agent may change the case of its own name");
    assert_eq!(s.list_agents().unwrap().len(), 2, "the refused calls made nothing");
}
