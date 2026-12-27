//! Schema 25: what an agent proposes for the agents. Nothing is made until the owner approves. Every folder is a temp folder.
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

fn want(name: &str) -> NewAgentProposal {
    NewAgentProposal { name: name.into(), role: "Researcher".into(), soul: None, reports_to: None, tier: None, department: None }
}

fn agent(s: &Store, name: &str) -> Agent {
    s.create_agent(NewAgent { name: name.into(), role: "Writer".into(), reports_to: None, soul: None, tier: None, department: None, max_runs: None }).unwrap()
}

fn code(err: Error) -> &'static str {
    match err {
        Error::Conflict { code, .. } => code,
        Error::Invalid { field, .. } => field,
        Error::NotFound { what } => what,
        other => panic!("unexpected error {other:?}"),
    }
}

#[test]
fn a_proposal_makes_no_agent_until_it_is_approved_and_then_the_agent_has_only_defaults() {
    let (_dir, s, log) = open();
    let boss = agent(&s, "Boss");
    let soul = "## Personality\nCalm.\n\n## Rules\nCite sources.".to_owned();
    let p = s
        .propose_agent(NewAgentProposal { soul: Some(soul.clone()), reports_to: Some(boss.id.clone()), tier: Some(AgentTier::Manager), department: Some("Research".into()), ..want("Scout") })
        .unwrap();
    assert_eq!((p.name.as_str(), p.reports_to_name.as_deref(), p.soul.as_str()), ("Scout", Some("Boss"), soul.as_str()));
    assert_eq!(s.list_agents().unwrap().len(), 1, "no agent yet");
    assert_eq!(s.list_agent_proposals().unwrap(), vec![p.clone()]);

    log.lock().unwrap().clear();
    let made = s.approve_agent_proposal(&p.id).unwrap();
    assert_eq!((made.name.as_str(), made.tier, made.department.as_deref(), made.soul_version, made.reports_to.as_deref()),
        ("Scout", AgentTier::Manager, Some("Research"), 1, Some(boss.id.as_str())));
    assert_eq!(made.soul, soul);
    // Least privilege: nothing but the defaults of create_agent.
    assert_eq!((made.model, made.browser, made.status), (None, false, AgentStatus::Idle));
    assert!(made.folder_grants.is_empty() && made.skill_ids.is_empty());
    assert!(s.list_agent_proposals().unwrap().is_empty());
    let log = log.lock().unwrap();
    assert!(log.iter().any(|c| c.collection == Collection::Agents && c.kind == ChangeKind::Created && c.id.as_deref() == Some(made.id.as_str())));
    assert!(log.iter().any(|c| c.collection == Collection::Agents && c.kind == ChangeKind::Deleted && c.id.as_deref() == Some(p.id.as_str())));
}

#[test]
fn one_manager_proposal_creates_both_agents_atomically() {
    let (dir, s, _) = open();
    let manager = NewAgentProposal { tier: Some(AgentTier::Manager), ..want("Manager") };
    let worker = ProposedWorker { name: "Writer".into(), role: "Drafts notes".into(), soul: Some("Cite sources.".into()) };
    let proposal = s.propose_agent_with_worker(manager, Some(worker.clone())).unwrap();
    assert_eq!(proposal.worker, Some(worker));
    assert!(s.list_agents().unwrap().is_empty());
    assert_eq!(code(s.propose_agent(want("writer")).unwrap_err()), "name_taken");

    let collision = agent(&s, "Writer");
    assert_eq!(code(s.approve_agent_proposal(&proposal.id).unwrap_err()), "name_taken");
    assert_eq!(s.list_agent_proposals().unwrap().as_slice(), std::slice::from_ref(&proposal));
    assert_eq!(s.list_agents().unwrap().len(), 1);
    assert!(!dir.path().join("agents/manager").exists());

    s.delete_agent(&collision.id).unwrap();
    let manager = s.approve_agent_proposal(&proposal.id).unwrap();
    let worker = s.list_agents().unwrap().into_iter().find(|agent| agent.name == "Writer").unwrap();
    assert_eq!(worker.reports_to.as_deref(), Some(manager.id.as_str()));
    let worker_file = dir.path().join("agents/writer/agent.json");
    let worker_json: serde_json::Value = serde_json::from_slice(&std::fs::read(worker_file).unwrap()).unwrap();
    assert_eq!(worker_json["reportsTo"], "manager");
    assert!(s.list_agent_proposals().unwrap().is_empty());
}

#[test]
fn a_rejected_proposal_is_gone_and_makes_no_agent() {
    let (_dir, s, _log) = open();
    let p = s.propose_agent(want("Scout")).unwrap();
    s.reject_agent_proposal(&p.id).unwrap();
    assert!(s.list_agent_proposals().unwrap().is_empty() && s.list_agents().unwrap().is_empty());
    assert_eq!(code(s.reject_agent_proposal(&p.id).unwrap_err()), "proposal");
    assert_eq!(code(s.approve_agent_proposal(&p.id).unwrap_err()), "proposal");
}

#[test]
fn at_most_five_proposals_wait() {
    let (_dir, s, _log) = open();
    for i in 0..MAX_AGENT_PROPOSALS {
        s.propose_agent(want(&format!("Agent {i}"))).unwrap();
    }
    assert_eq!(code(s.propose_agent(want("One more")).unwrap_err()), "too_many_proposals");
}

#[test]
fn a_name_that_an_agent_or_a_waiting_proposal_has_is_refused() {
    let (_dir, s, _log) = open();
    agent(&s, "Mira");
    assert_eq!(code(s.propose_agent(want("  mira ")).unwrap_err()), "name_taken");
    s.propose_agent(want("Scout")).unwrap();
    assert_eq!(code(s.propose_agent(want("SCOUT")).unwrap_err()), "name_taken");
}

#[test]
fn the_input_rules_are_those_of_create_agent() {
    let (_dir, s, _log) = open();
    assert_eq!(code(s.propose_agent(want("   ")).unwrap_err()), "name");
    let long = "x".repeat(validate::SOUL_MAX + 1);
    assert_eq!(code(s.propose_agent(NewAgentProposal { soul: Some(long), ..want("Scout") }).unwrap_err()), "soul");
    assert_eq!(code(s.propose_agent(NewAgentProposal { tier: Some(AgentTier::Ceo), ..want("Boss2") }).unwrap_err()), "tier");
    assert!(s.list_agent_proposals().unwrap().is_empty());
}

#[test]
fn the_manager_must_exist_when_proposed_and_when_approved() {
    let (_dir, s, _log) = open();
    let ghost = "00000000-0000-4000-8000-000000000000".to_owned();
    assert_eq!(code(s.propose_agent(NewAgentProposal { reports_to: Some(ghost), ..want("Scout") }).unwrap_err()), "reportsTo");
    let boss = agent(&s, "Boss");
    let p = s.propose_agent(NewAgentProposal { reports_to: Some(boss.id.clone()), ..want("Scout") }).unwrap();
    s.delete_agent(&boss.id).unwrap();
    assert_eq!(code(s.approve_agent_proposal(&p.id).unwrap_err()), "reportsTo");
    assert_eq!(s.list_agent_proposals().unwrap().len(), 1, "the proposal stays so the owner can reject it");
    assert!(s.list_agents().unwrap().is_empty(), "nothing is left half made");
}

#[test]
fn an_approval_whose_name_is_now_taken_is_refused_and_the_proposal_stays() {
    let (_dir, s, _log) = open();
    let p = s.propose_agent(want("Scout")).unwrap();
    agent(&s, "scout");
    assert_eq!(code(s.approve_agent_proposal(&p.id).unwrap_err()), "name_taken");
    assert_eq!((s.list_agents().unwrap().len(), s.list_agent_proposals().unwrap().len()), (1, 1));
    s.reject_agent_proposal(&p.id).unwrap();
}

#[test]
fn a_schema_24_file_moves_to_25_and_keeps_the_proposals_table_empty() {
    let dir = tempfile::tempdir().unwrap();
    let noop: Notifier = Arc::new(|_| {});
    drop(Store::open_with(dir.path(), noop.clone(), &MIGRATIONS[..24]).unwrap());
    let s = Store::open(dir.path(), noop).unwrap();
    assert_eq!(s.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    assert!(s.list_agent_proposals().unwrap().is_empty());
}
