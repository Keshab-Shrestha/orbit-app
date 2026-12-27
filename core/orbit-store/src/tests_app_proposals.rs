//! Schema 16 (ADR-076): what an agent proposes for apps. Nothing changes until the owner approves. Every folder is a temp folder.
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

const PAGE: &str = "<!doctype html><p>hi</p>";

fn create(name: &str) -> NewAppProposal {
    NewAppProposal { action: ProposalAction::Create, app_id: None, name: Some(name.into()), description: Some("A small app.".into()), html: Some(PAGE.into()), can_ask: false }
}

fn change(id: &str, html: &str) -> NewAppProposal {
    NewAppProposal { action: ProposalAction::Update, app_id: Some(id.into()), name: Some("New name".into()), description: Some("New.".into()), html: Some(html.into()), can_ask: true }
}

fn remove(id: &str) -> NewAppProposal {
    NewAppProposal { action: ProposalAction::Remove, app_id: Some(id.into()), name: None, description: None, html: None, can_ask: false }
}

fn code(err: Error) -> &'static str {
    match err {
        Error::Rejected { code, .. } | Error::Conflict { code, .. } => code,
        Error::Invalid { field, .. } => field,
        Error::NotFound { what } => what,
        other => panic!("unexpected error {other:?}"),
    }
}

fn app(s: &Store, name: &str) -> App {
    s.create_app(NewApp { name: name.into(), description: "A small app.".into(), html: PAGE.into(), kind: AppKind::Html, can_ask: false }).unwrap()
}

#[test]
fn a_proposal_changes_nothing_until_it_is_approved() {
    let (_dir, s, log) = open();
    let p = s.propose_app(create("Timer")).unwrap();
    assert_eq!((p.action, p.name.as_deref(), p.app_id.as_deref()), (ProposalAction::Create, Some("Timer"), None));
    assert!(s.list_apps().unwrap().is_empty(), "no app yet");
    assert_eq!(s.list_app_proposals().unwrap().len(), 1);
    assert_eq!(s.get_app_proposal(&p.id).unwrap().html.as_deref(), Some(PAGE));

    let made = s.approve_app_proposal(&p.id).unwrap().unwrap();
    assert_eq!((made.id.as_str(), made.version), ("timer", 1));
    assert!(s.list_app_proposals().unwrap().is_empty(), "the proposal is gone");
    assert_eq!(code(s.approve_app_proposal(&p.id).unwrap_err()), "proposal", "it cannot be approved twice");
    assert!(log.lock().unwrap().iter().any(|c| c.collection == Collection::Apps && c.kind == ChangeKind::Created && c.id.as_deref() == Some("timer")));
}

#[test]
fn an_update_and_a_remove_wait_for_the_owner_too() {
    let (_dir, s, _log) = open();
    let a = app(&s, "Timer");
    s.app_note_set(&a.id, "k", "v").unwrap();

    let up = s.propose_app(change(&a.id, "<p>v2</p>")).unwrap();
    assert_eq!(up.app_name.as_deref(), Some("Timer"), "the card can say what it changes");
    assert_eq!(s.get_app_page(&a.id).unwrap().html, PAGE, "not changed yet");
    let changed = s.approve_app_proposal(&up.id).unwrap().unwrap();
    assert_eq!((changed.version, changed.name.as_str(), changed.can_ask), (2, "New name", true));
    assert_eq!(s.app_note_get(&a.id, "k").unwrap().as_deref(), Some("v"), "the notes stay");

    let rm = s.propose_app(remove(&a.id)).unwrap();
    assert!(s.get_app(&a.id).is_ok(), "not removed yet");
    assert_eq!(s.approve_app_proposal(&rm.id).unwrap(), None);
    assert_eq!(code(s.get_app(&a.id).unwrap_err()), "app");
    assert!(s.list_app_proposals().unwrap().is_empty());
}

#[test]
fn a_rejected_proposal_is_deleted_and_changes_nothing() {
    let (_dir, s, _log) = open();
    let a = app(&s, "Timer");
    let p = s.propose_app(remove(&a.id)).unwrap();
    s.reject_app_proposal(&p.id).unwrap();
    assert!(s.get_app(&a.id).is_ok());
    assert!(s.list_app_proposals().unwrap().is_empty());
    assert_eq!(code(s.reject_app_proposal(&p.id).unwrap_err()), "proposal");
}

#[test]
fn bad_proposals_are_refused_at_once() {
    let (_dir, s, _log) = open();
    let a = app(&s, "Timer");
    let mut outside = create("X");
    outside.html = Some("<script>fetch('/x')</script>".into());
    assert_eq!(code(s.propose_app(outside).unwrap_err()), "app_reaches_outside");
    let mut nameless = create("X");
    nameless.name = None;
    assert_eq!(code(s.propose_app(nameless).unwrap_err()), "name");
    let mut with_id = create("X");
    with_id.app_id = Some(a.id.clone());
    assert_eq!(code(s.propose_app(with_id).unwrap_err()), "appId");
    assert_eq!(code(s.propose_app(change("gone", PAGE)).unwrap_err()), "app");
    assert_eq!(code(s.propose_app(change("Bad Id", PAGE)).unwrap_err()), "id");
    let mut no_target = remove(&a.id);
    no_target.app_id = None;
    assert_eq!(code(s.propose_app(no_target).unwrap_err()), "appId");
    assert!(s.list_app_proposals().unwrap().is_empty());
}

#[test]
fn a_new_proposal_for_the_same_app_replaces_the_old_one_and_ten_is_the_most() {
    let (_dir, s, _log) = open();
    let a = app(&s, "Timer");
    let first = s.propose_app(change(&a.id, "<p>one</p>")).unwrap();
    let second = s.propose_app(change(&a.id, "<p>two</p>")).unwrap();
    let waiting = s.list_app_proposals().unwrap();
    assert_eq!(waiting.len(), 1);
    assert_eq!(waiting[0].id, second.id);
    assert_eq!(code(s.get_app_proposal(&first.id).unwrap_err()), "proposal");

    for n in 0..MAX_PROPOSALS - 1 {
        s.propose_app(create(&format!("App {n}"))).unwrap();
    }
    assert_eq!(code(s.propose_app(create("One more")).unwrap_err()), "too_many_proposals");
}

#[test]
fn deleting_an_app_drops_its_waiting_proposals_and_a_full_store_refuses_a_create_at_approval() {
    let (_dir, s, _log) = open();
    let a = app(&s, "Timer");
    let p = s.propose_app(change(&a.id, "<p>x</p>")).unwrap();
    s.delete_app(&a.id).unwrap();
    assert_eq!(code(s.get_app_proposal(&p.id).unwrap_err()), "proposal");

    let wait = s.propose_app(create("Late")).unwrap();
    for n in 0..MAX_APPS {
        app(&s, &format!("Fill {n}"));
    }
    assert_eq!(code(s.approve_app_proposal(&wait.id).unwrap_err()), "too_many_apps");
    assert!(s.get_app_proposal(&wait.id).is_ok(), "it stays, so the owner can reject it");
    assert_eq!(s.list_apps().unwrap().len(), MAX_APPS);
}
