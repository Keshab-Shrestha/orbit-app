//! ADR-181 (S5): the CEO makes an agent at once, inside hard limits. Every folder is a temp folder.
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

fn owner_agent(s: &Store, name: &str, tier: AgentTier, reports_to: Option<&str>) -> Agent {
    s.create_agent(NewAgent {
        name: name.into(),
        role: "Lead".into(),
        reports_to: reports_to.map(str::to_owned),
        soul: None,
        tier: Some(tier),
        department: None,
        max_runs: None,
    })
    .unwrap()
}

/// A CEO and a manager under it.
fn team(s: &Store) -> (Agent, Agent) {
    let ceo = owner_agent(s, "Prime", AgentTier::Ceo, None);
    let manager = owner_agent(s, "Boss", AgentTier::Manager, Some(&ceo.id));
    (ceo, manager)
}

fn want(name: &str, tier: Option<AgentTier>, reports_to: Option<&str>) -> NewAgentProposal {
    NewAgentProposal {
        name: name.into(),
        role: "Writer".into(),
        soul: Some("## Personality\nCalm.\n\n## Rules\nCite sources.".into()),
        reports_to: reports_to.map(str::to_owned),
        tier,
        department: None,
    }
}

fn field(err: Error) -> &'static str {
    match err {
        Error::Conflict { code, .. } => code,
        Error::Invalid { field, .. } => field,
        other => panic!("unexpected error {other:?}"),
    }
}

#[test]
fn without_a_ceo_nothing_is_made_and_the_caller_may_propose() {
    let (_dir, s, _log) = open();
    let boss = owner_agent(&s, "Boss", AgentTier::Manager, None);
    assert!(s.ceo_create_agent(want("Mira", None, Some(&boss.id))).unwrap().is_none());
    assert_eq!(s.list_agents().unwrap().len(), 1);
}

#[test]
fn a_ceo_makes_an_agent_at_once_with_only_defaults_and_the_mark() {
    let (_dir, s, log) = open();
    let (_ceo, boss) = team(&s);
    let made = s.ceo_create_agent(want("Mira", None, Some(&boss.id))).unwrap().unwrap();
    assert_eq!(made.created_by, AgentOrigin::Ceo);
    assert_eq!(made.reports_to.as_deref(), Some(boss.id.as_str()));
    assert_eq!(made.tier, AgentTier::Agent);
    assert!(!made.browser && made.folder_grants.is_empty() && made.skill_ids.is_empty() && made.model.is_none());
    assert_eq!(made.soul_version, 1);
    assert!(made.soul.contains("Cite sources."));
    assert_eq!(s.get_agent(&made.id).unwrap().created_by, AgentOrigin::Ceo);
    assert_eq!(boss.created_by, AgentOrigin::Owner);
    assert!(log.lock().unwrap().iter().any(|c| c.id.as_deref() == Some(made.id.as_str()) && c.kind == ChangeKind::Created));
}

#[test]
fn a_manager_with_no_named_manager_reports_to_the_ceo() {
    let (_dir, s, _log) = open();
    let (ceo, _boss) = team(&s);
    let made = s.ceo_create_agent(want("Head of Research", Some(AgentTier::Manager), None)).unwrap().unwrap();
    assert_eq!(made.reports_to.as_deref(), Some(ceo.id.as_str()));
    assert_eq!(made.tier, AgentTier::Manager);
}

#[test]
fn an_agent_names_a_manager_or_the_ceo_and_nothing_is_made_when_it_does_not() {
    let (_dir, s, _log) = open();
    let (ceo, boss) = team(&s);
    let plain = s.ceo_create_agent(want("Mira", None, Some(&boss.id))).unwrap().unwrap();
    assert_eq!(field(s.ceo_create_agent(want("Ravi", None, None)).unwrap_err()), "reportsTo");
    assert_eq!(field(s.ceo_create_agent(want("Ravi", None, Some(&plain.id))).unwrap_err()), "reportsTo");
    assert_eq!(field(s.ceo_create_agent(want("Ravi", None, Some("00000000-0000-4000-8000-000000000000"))).unwrap_err()), "reportsTo");
    // The CEO itself is a good manager.
    assert!(s.ceo_create_agent(want("Ravi", None, Some(&ceo.id))).unwrap().is_some());
    assert_eq!(s.list_agents().unwrap().len(), 4);
}

#[test]
fn a_secret_in_the_soul_or_the_role_is_refused_and_nothing_is_made() {
    let (_dir, s, _log) = open();
    let (_ceo, boss) = team(&s);
    let mut leaky = want("Mira", None, Some(&boss.id));
    leaky.soul = Some("Use the password hunter2 to log in.".into());
    assert_eq!(field(s.ceo_create_agent(leaky).unwrap_err()), "soul");
    let mut role = want("Ravi", None, Some(&boss.id));
    role.role = "Holds the api key".into();
    assert_eq!(field(s.ceo_create_agent(role).unwrap_err()), "soul");
    assert_eq!(s.list_agents().unwrap().len(), 2);
}

#[test]
fn a_taken_name_and_a_second_ceo_are_refused() {
    let (_dir, s, _log) = open();
    let (_ceo, boss) = team(&s);
    s.ceo_create_agent(want("Mira", None, Some(&boss.id))).unwrap().unwrap();
    assert_eq!(field(s.ceo_create_agent(want(" mira ", None, Some(&boss.id))).unwrap_err()), "name_taken");
    assert_eq!(field(s.ceo_create_agent(want("Another", Some(AgentTier::Ceo), None)).unwrap_err()), "tier");
}

#[test]
fn the_limit_stops_the_ceo_and_a_removed_agent_makes_room() {
    let (_dir, s, _log) = open();
    let (_ceo, boss) = team(&s);
    let mut first = None;
    for index in 0..MAX_CEO_AGENTS {
        let made = s.ceo_create_agent(want(&format!("Agent {index}"), None, Some(&boss.id))).unwrap().unwrap();
        first.get_or_insert(made.id);
    }
    // The limit counts only the agents of the CEO. The two that the owner made do not count.
    assert!(s.ceo_create_agent(want("One too many", None, Some(&boss.id))).unwrap().is_none());
    s.delete_agent(&first.unwrap()).unwrap();
    assert!(s.ceo_create_agent(want("One too many", None, Some(&boss.id))).unwrap().is_some());
}

// ADR-181 (S5b). The CEO makes an own skill at once, inside hard limits.
fn skill(name: &str, body: &str) -> NewOwnSkill {
    NewOwnSkill { name: name.into(), description: "How to review".into(), body: body.into(), source_ref: None }
}

#[test]
fn without_a_ceo_no_skill_is_made() {
    let (_dir, s, _log) = open();
    assert!(s.ceo_create_skill(skill("Code review", "# Steps\n1. Read the diff")).unwrap().is_none());
    assert!(list_own_skills(&s.skills_root()).is_empty());
}

#[test]
fn a_ceo_makes_a_skill_with_the_marker_and_the_owner_can_delete_it() {
    let (_dir, s, log) = open();
    team(&s);
    let made = s.ceo_create_skill(skill("Code review", "# Steps\n1. Read the diff")).unwrap().unwrap();
    assert!(made.ceo);
    assert_eq!(made.id, "own:code-review");
    let marker = std::fs::read_to_string(s.skills_root().join("code-review/CEO.json")).unwrap();
    assert!(marker.contains("\"createdBy\":\"ceo\"") && marker.contains("\"createdAt\":"), "{marker}");
    assert!(get_own_skill(&s.skills_root(), &made.id).unwrap().ceo);
    // A skill of the owner has no marker.
    let own = create_own_skill(&s.skills_root(), skill("Writing", "Be short.")).unwrap();
    assert!(!own.ceo);
    assert!(log.lock().unwrap().iter().any(|c| c.id.as_deref() == Some("own:code-review") && c.kind == ChangeKind::Created));
    // The owner removes it like any skill.
    delete_own_skill(&s.skills_root(), &made.id).unwrap();
    assert!(!s.skills_root().join("code-review").exists());
}

#[test]
fn a_secret_a_long_text_and_a_taken_name_are_refused_and_nothing_is_made() {
    let (_dir, s, _log) = open();
    team(&s);
    assert_eq!(field(s.ceo_create_skill(skill("Deploy", "Use the api key abc to deploy")).unwrap_err()), "body");
    assert_eq!(field(s.ceo_create_skill(skill("Long", &"x ".repeat(MAX_CEO_SKILL_BYTES))).unwrap_err()), "body");
    assert!(list_own_skills(&s.skills_root()).is_empty());
    s.ceo_create_skill(skill("Alpha", "a")).unwrap().unwrap();
    assert_eq!(field(s.ceo_create_skill(skill("alpha", "b")).unwrap_err()), "skill_exists");
    assert_eq!(list_own_skills(&s.skills_root()).len(), 1);
}

#[test]
fn the_skill_limit_counts_only_the_skills_of_the_ceo_and_a_delete_makes_room() {
    let (_dir, s, _log) = open();
    team(&s);
    create_own_skill(&s.skills_root(), skill("Owner skill", "o")).unwrap();
    let mut first = None;
    for index in 0..MAX_CEO_SKILLS {
        let made = s.ceo_create_skill(skill(&format!("Skill {index}"), "text")).unwrap().unwrap();
        first.get_or_insert(made.id);
    }
    assert!(s.ceo_create_skill(skill("One too many", "text")).unwrap().is_none());
    delete_own_skill(&s.skills_root(), &first.unwrap()).unwrap();
    assert!(s.ceo_create_skill(skill("One too many", "text")).unwrap().is_some());
}

#[test]
fn a_link_in_place_of_the_marker_does_not_make_a_skill_of_the_ceo() {
    let (dir, s, _log) = open();
    let own = create_own_skill(&s.skills_root(), skill("Owner skill", "o")).unwrap();
    let target = dir.path().join("elsewhere.json");
    std::fs::write(&target, "{}").unwrap();
    std::os::unix::fs::symlink(&target, s.skills_root().join("owner-skill/CEO.json")).unwrap();
    assert!(!get_own_skill(&s.skills_root(), &own.id).unwrap().ceo);
}
