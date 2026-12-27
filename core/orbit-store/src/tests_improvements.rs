//! Improver proposals, approval, rejection and revert. Every folder is a temp folder.
use super::*;
use tempfile::TempDir;

const SOUL: ImprovementKind = ImprovementKind::Soul;

fn open() -> (TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path(), Arc::new(|_| {})).unwrap();
    (dir, store)
}

fn agent(s: &Store, name: &str, soul: &str) -> Agent {
    s.create_agent(NewAgent { name: name.into(), role: "Writer".into(), reports_to: None, soul: Some(soul.into()), tier: None, department: None, max_runs: None }).unwrap()
}

fn edit(target: &str, text: &str, caller: Option<&str>) -> NewImprovement {
    NewImprovement { kind: SOUL, target: target.into(), text: text.into(), why: "rated low".into(), evidence: vec![], caller_agent: caller.map(str::to_owned), source_ref: None, expected_text: None }
}

fn code(err: Error) -> String {
    match err {
        Error::Rejected { code, .. } | Error::Conflict { code, .. } => code.to_owned(),
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn a_small_edit_with_run_evidence_waits_and_retains_its_source_after_approval() {
    let (_d, s) = open();
    let a = agent(&s, "Scout", "Calm.");
    let mut proposal = edit(&a.id, "Calm.\nCheck dates.", None);
    let origin = SuggestionSource {
        thread_id: "mcp:review".into(), title: Some("Review test".into()),
        environment_id: Some("fixture-machine".into()), task_run_id: Some("test-run".into()), task_id: None,
    };
    proposal.source_ref = Some(origin.clone());
    let row = s.submit_improvement(proposal).unwrap();
    assert_eq!((row.state, row.applied_version), (ImprovementState::Proposed, None));
    assert_eq!(s.get_agent(&a.id).unwrap().soul, "Calm.");
    let approved = s.approve_improvement(&row.id).unwrap();
    assert_eq!(approved.source_ref, Some(origin));
    assert_eq!(approved.applied_version, Some(2));
    assert_eq!(s.get_agent(&a.id).unwrap().soul, "Calm.\nCheck dates.");
}

#[test]
fn a_large_edit_waits_and_changes_nothing() {
    let (_d, s) = open();
    let a = agent(&s, "Scout", "Calm.");
    let row = s.submit_improvement(edit(&a.id, "Brand new soul.", None)).unwrap();
    assert_eq!((row.state, row.applied_version), (ImprovementState::Proposed, None));
    assert_eq!(s.get_agent(&a.id).unwrap().soul, "Calm.");
}

#[test]
fn refusals_store_nothing() {
    let (_d, s) = open();
    let a = agent(&s, "Scout", "Calm.");
    let b = agent(&s, "Other", "Calm.");
    assert_eq!(code(s.submit_improvement(edit(&a.id, "Calm.", None)).unwrap_err()), "REFUSED");
    assert_eq!(code(s.submit_improvement(edit(&a.id, "Calm.\nx", Some(&a.id))).unwrap_err()), "REFUSED");
    assert_eq!(code(s.submit_improvement(edit(&"0".repeat(8), "x", None)).unwrap_err()), "REFUSED");
    assert_eq!(code(s.submit_improvement(edit(&new_id(), "x", None)).unwrap_err()), "REFUSED");
    let mut skill = edit("project:foo", "x", None);
    skill.kind = ImprovementKind::Skill;
    assert_eq!(code(s.submit_improvement(skill).unwrap_err()), "REFUSED");
    assert!(s.list_improvements(None, 100).unwrap().is_empty());
    assert!(s.submit_improvement(edit(&b.id, "Calm.\nok", Some(&a.id))).is_ok(), "another agent may edit");
}

#[test]
fn approve_applies_a_proposal_and_a_changed_target_conflicts() {
    let (_d, s) = open();
    let a = agent(&s, "Scout", "Calm.");
    let p = s.submit_improvement(edit(&a.id, "Whole new.", None)).unwrap();
    let done = s.approve_improvement(&p.id).unwrap();
    assert_eq!((done.state, done.applied_version), (ImprovementState::Applied, Some(2)));
    assert_eq!(code(s.approve_improvement(&p.id).unwrap_err()), "not_proposed");
    let q = s.submit_improvement(edit(&a.id, "Another new.", None)).unwrap();
    s.add_soul_version(&a.id, "Edited by hand.").unwrap();
    assert_eq!(code(s.approve_improvement(&q.id).unwrap_err()), "changed_since");
    assert_eq!(s.reject_improvement(&q.id).unwrap().state, ImprovementState::Rejected);
    assert_eq!(code(s.reject_improvement(&q.id).unwrap_err()), "not_proposed");
}

#[test]
fn revert_writes_the_old_text_as_a_new_version_unless_it_changed() {
    let (_d, s) = open();
    let a = agent(&s, "Scout", "Calm.");
    let row = s.submit_improvement(edit(&a.id, "Calm.\nx", None)).unwrap();
    s.approve_improvement(&row.id).unwrap();
    let back = s.revert_improvement(&row.id).unwrap();
    assert_eq!(back.state, ImprovementState::Reverted);
    let now = s.get_agent(&a.id).unwrap();
    assert_eq!((now.soul.as_str(), now.soul_version), ("Calm.", 3));
    assert_eq!(code(s.revert_improvement(&row.id).unwrap_err()), "not_applied");
    let row2 = s.submit_improvement(edit(&a.id, "Calm.\ny", None)).unwrap();
    s.approve_improvement(&row2.id).unwrap();
    s.add_soul_version(&a.id, "By hand.").unwrap();
    assert_eq!(code(s.revert_improvement(&row2.id).unwrap_err()), "changed_since");
}

#[test]
fn an_own_skill_is_edited_and_reverted_through_its_file() {
    let (dir, s) = open();
    let root = dir.path().join("skills");
    let sk = create_own_skill(&root, NewOwnSkill { name: "Backend".into(), description: "d".into(), body: "Body.".into(), source_ref: None }).unwrap();
    let mut e = edit(&sk.id, "Body.\nMore.", None);
    e.kind = ImprovementKind::Skill;
    let row = s.submit_improvement(e).unwrap();
    assert_eq!((row.state, row.applied_version), (ImprovementState::Proposed, None));
    assert_eq!(get_own_skill(&root, &sk.id).unwrap().body, "Body.");
    s.approve_improvement(&row.id).unwrap();
    assert_eq!(get_own_skill(&root, &sk.id).unwrap().body, "Body.\nMore.");
    assert_eq!(s.compare_skill_version(&sk.id, "1").unwrap().previous.body, "Body.");
    s.revert_improvement(&row.id).unwrap();
    assert_eq!(get_own_skill(&root, &sk.id).unwrap().body, "Body.");
    assert_eq!(s.compare_skill_version(&sk.id, "2").unwrap().previous.body, "Body.\nMore.");
}

#[test]
fn list_filters_by_state_newest_first_and_validates_why_and_evidence() {
    let (_d, s) = open();
    let a = agent(&s, "Scout", "Calm.");
    let one = s.submit_improvement(edit(&a.id, "Calm.\na", None)).unwrap();
    let two = s.submit_improvement(edit(&a.id, "New.", None)).unwrap();
    let all = s.list_improvements(None, 100).unwrap();
    assert_eq!(all.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), vec![two.id.as_str(), one.id.as_str()]);
    assert_eq!(s.list_improvements(Some(ImprovementState::Proposed), 100).unwrap().len(), 2);
    let mut bad = edit(&a.id, "Calm.\na\nb", None);
    bad.why = " ".into();
    assert!(matches!(s.submit_improvement(bad), Err(Error::Invalid { field: "why", .. })));
    let mut bad = edit(&a.id, "Calm.\na\nb", None);
    bad.evidence = vec!["x".into(); 11];
    assert!(matches!(s.submit_improvement(bad), Err(Error::Invalid { field: "evidence", .. })));
}

#[test]
fn the_table_keeps_500_rows_and_drops_the_oldest_settled_first() {
    let (_d, s) = open();
    let a = agent(&s, "Scout", "Calm.");
    let first = s.submit_improvement(edit(&a.id, "New one.", None)).unwrap(); // proposed: stays
    for i in 0..IMPROVEMENTS_MAX + 5 {
        let row = s.submit_improvement(edit(&a.id, &format!("Rewrite {i}"), None)).unwrap();
        s.reject_improvement(&row.id).unwrap();
    }
    assert_eq!(s.list_improvements(None, 1000).unwrap().len(), 100, "a list is capped at 100");
    let conn = s.lock();
    let n: i64 = conn.query_row("SELECT COUNT(*) FROM improvements", [], |r| r.get(0)).unwrap();
    assert_eq!(n as usize, IMPROVEMENTS_MAX);
    drop(conn);
    assert!(s.get_improvement(&first.id).is_ok());
}

#[test]
fn the_review_counts_ratings_of_the_last_30_days() {
    let (_d, s) = open();
    let a = agent(&s, "Scout", "Calm.");
    for (title, rating) in [("t1", 1u8), ("t2", 5), ("task-three", 2)] {
        let t = s.create_task(NewTask { title: title.into(), detail: Some("d".repeat(400)), agent_id: Some(a.id.clone()), labels: None, parent_id: None }).unwrap();
        s.update_task(&t.id, serde_json::from_value(serde_json::json!({"rating": rating})).unwrap()).unwrap();
    }
    let r = &s.agent_reviews().unwrap()[0];
    assert_eq!((r.tasks, r.ratings, r.low.len()), (3, 3, 2));
    assert!((r.avg_rating.unwrap() - 8.0 / 3.0).abs() < 1e-9);
    assert_eq!(r.low[0].detail.chars().count(), 300);
}

#[test]
fn the_review_lists_a_task_with_only_a_note_and_skips_a_plain_good_one() {
    let (_d, s) = open();
    let a = agent(&s, "Scout", "Calm.");
    let mk = |title: &str, v: serde_json::Value| {
        let t = s.create_task(NewTask { title: title.into(), detail: None, agent_id: Some(a.id.clone()), labels: None, parent_id: None }).unwrap();
        s.update_task(&t.id, serde_json::from_value(v).unwrap()).unwrap();
    };
    mk("noted", serde_json::json!({"rating": 4, "ratingNote": "Too long"}));
    mk("bad", serde_json::json!({"rating": 1}));
    mk("good", serde_json::json!({"rating": 5}));
    let low = &s.agent_reviews().unwrap()[0].low;
    let got: Vec<_> = low.iter().map(|l| (l.title.as_str(), l.rating, l.note.as_deref())).collect();
    assert_eq!(got, vec![("bad", Some(1), None), ("noted", Some(4), Some("Too long"))]);
}
