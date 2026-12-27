//! The `agent` command of the helper socket (ADR-082). A real store in a temp folder, the real hub and socket. Computer control stays
//! off all through: calling an agent is not computer control. An agent can list the agents and make a queued task for one of them.
use orbit_proxy::{
    api::ApiState,
    computer::{ComputerHub, socket},
};
use orbit_store::{AgentPatch, AgentStatus, NewAgent, Store};
use serde_json::{Value, json};
use std::{os::unix::fs::MetadataExt, sync::Arc, time::Duration};
use tempfile::TempDir;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{UnixListener, UnixStream},
};

struct Rig {
    store: Arc<Store>,
    conn: BufReader<UnixStream>,
    _dir: TempDir,
    _sock: TempDir,
}

async fn say(c: &mut BufReader<UnixStream>, line: &str) {
    c.get_mut().write_all(format!("{line}\n").as_bytes()).await.unwrap();
}

async fn hear(c: &mut BufReader<UnixStream>) -> Value {
    let mut line = String::new();
    tokio::time::timeout(Duration::from_secs(5), c.read_line(&mut line)).await.expect("an answer in time").unwrap();
    serde_json::from_str(&line).unwrap()
}

async fn ask(r: &mut Rig, line: Value) -> Value {
    say(&mut r.conn, &line.to_string()).await;
    hear(&mut r.conn).await
}

async fn rig() -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let api = ApiState::open(dir.path());
    let store = api.store().unwrap().clone();
    let hub = ComputerHub::new();
    hub.attach_store(store.clone());
    let sock = tempfile::tempdir().unwrap();
    let path = sock.path().join("t.sock");
    let listener = UnixListener::bind(&path).unwrap();
    socket::serve(hub, listener, Arc::from("t"), std::fs::metadata(&path).unwrap().uid());
    let mut conn = BufReader::new(UnixStream::connect(&path).await.unwrap());
    say(&mut conn, r#"{"cmd":"hello","token":"t"}"#).await;
    assert_eq!(hear(&mut conn).await["ok"], true);
    Rig { store, conn, _dir: dir, _sock: sock }
}

fn agent(store: &Store, name: &str) -> String {
    store
        .create_agent(serde_json::from_value::<NewAgent>(json!({"name": name, "role": "Writer"})).unwrap())
        .unwrap()
        .id
}

#[tokio::test]
async fn the_first_manager_and_worker_use_one_proposal_even_with_ceo_enabled() {
    let mut r = rig().await;
    let ceo = agent(&r.store, "Boss");
    r.store.update_agent(&ceo, AgentPatch { tier: Some(orbit_store::AgentTier::Ceo), ..Default::default() }).unwrap();
    let result = ask(&mut r, json!({
        "cmd": "agent", "op": "propose", "ceo": true, "tier": "manager", "name": "Manager", "role": "Plans work",
        "worker": {"name": "Writer", "role": "Writes the notes"}
    })).await;
    assert_eq!(result["ok"], true, "{result}");
    assert_eq!(result["proposal"]["worker"]["name"], "Writer");
    assert_eq!(r.store.list_agents().unwrap().len(), 1);
    let id = result["proposal"]["id"].as_str().unwrap();
    let manager = r.store.approve_agent_proposal(id).unwrap();
    let all = r.store.list_agents().unwrap();
    assert_eq!(all.len(), 3);
    assert_eq!(all.iter().find(|agent| agent.name == "Writer").unwrap().reports_to.as_deref(), Some(manager.id.as_str()));
}

#[tokio::test]
async fn an_agent_lists_the_agents_and_makes_a_queued_task_with_the_soul_of_the_called_agent() {
    let mut r = rig().await;
    let none = ask(&mut r, json!({"cmd": "agent", "op": "list"})).await;
    assert_eq!((none["ok"].clone(), none["agents"].clone()), (json!(true), json!([])));

    let mira = agent(&r.store, "Mira");
    r.store.add_soul_version(&mira, "Be kind.").unwrap();
    let listed = ask(&mut r, json!({"cmd": "agent", "op": "list"})).await;
    assert_eq!(listed["agents"], json!([{"id": mira, "name": "Mira", "role": "Writer", "status": "idle", "tier": "agent", "department": null, "maxRuns": 3, "reportsTo": null, "manager": null}]));

    // A name with other case and spaces finds the agent. The task is queued, belongs to the agent and says where it came from.
    let made = ask(&mut r, json!({"cmd": "agent", "op": "task", "agent": "  mira ", "title": "Write the brief", "detail": "For Monday."})).await;
    assert_eq!((made["ok"].clone(), made["agent_id"].clone(), made["agent_name"].clone()), (json!(true), json!(mira), json!("Mira")));
    assert_eq!(made["soul"], json!("Be kind."), "the answer holds the newest soul text");
    let tasks = r.store.list_tasks().unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0].id, made["task_id"].as_str().unwrap());
    assert_eq!((tasks[0].title.as_str(), tasks[0].detail.as_str()), ("Write the brief", "For Monday."));
    assert_eq!(tasks[0].agent_id.as_deref(), Some(mira.as_str()));
    assert_eq!(tasks[0].labels, ["from-chat"]);
    assert_eq!(serde_json::to_value(tasks[0].state).unwrap(), json!("queued"));
}

#[tokio::test]
async fn one_agent_can_be_called_again_and_again() {
    let mut r = rig().await;
    let mira = agent(&r.store, "Mira");
    for n in 0..5 {
        let made = ask(&mut r, json!({"cmd": "agent", "op": "task", "agent": mira, "title": format!("Job {n}")})).await;
        assert_eq!(made["ok"], true, "call {n}");
    }
    assert_eq!(r.store.list_tasks().unwrap().len(), 5, "no limit and no busy check: each call makes its own task");
}

#[tokio::test]
async fn bad_calls_get_a_stable_code_and_make_no_task() {
    let mut r = rig().await;
    agent(&r.store, "Mira");
    let unknown = ask(&mut r, json!({"cmd": "agent", "op": "task", "agent": "Zed", "title": "x"})).await;
    assert_eq!((unknown["ok"].clone(), unknown["code"].clone()), (json!(false), json!("BAD_REQUEST")));
    assert!(unknown["message"].as_str().unwrap().contains("Mira"), "the refusal names the agents");
    let no_agent = ask(&mut r, json!({"cmd": "agent", "op": "task", "title": "x"})).await;
    assert_eq!(no_agent["code"], "BAD_REQUEST");
    let no_title = ask(&mut r, json!({"cmd": "agent", "op": "task", "agent": "Mira"})).await;
    assert_eq!(no_title["code"], "BAD_REQUEST");
    let empty_title = ask(&mut r, json!({"cmd": "agent", "op": "task", "agent": "Mira", "title": "   "})).await;
    assert_eq!(empty_title["code"], "BAD_REQUEST");
    let bad_op = ask(&mut r, json!({"cmd": "agent", "op": "run"})).await;
    assert_eq!(bad_op["code"], "BAD_REQUEST");
    assert!(r.store.list_tasks().unwrap().is_empty());
}

#[tokio::test]
async fn an_agent_line_with_an_unknown_field_is_refused() {
    assert!(socket::parse_command(r#"{"cmd":"agent","op":"list","runtime_mode":"full"}"#).is_err());
    assert!(socket::parse_command(r#"{"cmd":"agent","op":"task","title":"x","agent":"a","labels":["x"]}"#).is_err());
    assert!(socket::parse_command(r#"{"cmd":"agent","op":"list"}"#).is_ok());
}

fn report_to(store: &Store, id: &str, manager: &str) {
    let patch = AgentPatch { reports_to: Some(Some(manager.to_owned())), ..AgentPatch::default() };
    store.update_agent(id, patch).unwrap();
}

#[tokio::test]
async fn list_names_the_manager_and_the_status_of_each_agent() {
    let mut r = rig().await;
    let lead = agent(&r.store, "Lead");
    let mira = agent(&r.store, "Mira");
    report_to(&r.store, &mira, &lead);
    r.store.update_agent(&mira, AgentPatch { status: Some(AgentStatus::Paused), ..AgentPatch::default() }).unwrap();
    let listed = ask(&mut r, json!({"cmd": "agent", "op": "list"})).await;
    let rows = listed["agents"].as_array().unwrap();
    let row = |id: &str| rows.iter().find(|a| a["id"] == id).unwrap().clone();
    assert_eq!(row(&lead)["manager"], Value::Null);
    assert_eq!(row(&mira)["manager"], json!({"id": lead, "name": "Lead"}));
    assert_eq!(row(&mira)["status"], "paused", "a paused agent still lists, as the web menu lists it");
}

#[tokio::test]
async fn task_names_the_manager_and_the_team_without_paused_agents_ordered_by_name_and_capped() {
    let mut r = rig().await;
    let lead = agent(&r.store, "Lead");
    let solo = ask(&mut r, json!({"cmd": "agent", "op": "task", "agent": lead, "title": "a"})).await;
    assert_eq!((solo["manager"].clone(), solo["team"].clone()), (Value::Null, json!([])));

    let boss = agent(&r.store, "Boss");
    report_to(&r.store, &lead, &boss);
    let paused = agent(&r.store, "Aaa");
    report_to(&r.store, &paused, &lead);
    r.store.update_agent(&paused, AgentPatch { status: Some(AgentStatus::Paused), ..AgentPatch::default() }).unwrap();
    // Fourteen live reports: the answer keeps the first twelve by name.
    for n in (0..14).rev() {
        let id = agent(&r.store, &format!("W{n:02}"));
        report_to(&r.store, &id, &lead);
    }
    let made = ask(&mut r, json!({"cmd": "agent", "op": "task", "agent": lead, "title": "b"})).await;
    assert_eq!(made["manager"], json!({"id": boss, "name": "Boss"}));
    let names: Vec<&str> = made["team"].as_array().unwrap().iter().map(|m| m["name"].as_str().unwrap()).collect();
    let want: Vec<String> = (0..12).map(|n| format!("W{n:02}")).collect();
    assert_eq!(names, want, "paused Aaa is out, order by name, cap 12");
    assert_eq!(made["team"][0]["role"], "Writer");
}

#[tokio::test]
async fn task_with_a_real_parent_makes_a_child_a_missing_parent_makes_a_top_task_and_no_field_is_unchanged() {
    let mut r = rig().await;
    let mira = agent(&r.store, "Mira");
    let parent = r.store.create_task(serde_json::from_value(json!({"title": "Goal"})).unwrap()).unwrap();

    let kid = ask(&mut r, json!({"cmd": "agent", "op": "task", "agent": mira, "title": "Part", "parent_task_id": parent.id})).await;
    assert_eq!(kid["ok"], true, "{kid}");
    assert_eq!(r.store.get_task(kid["task_id"].as_str().unwrap()).unwrap().parent_id.as_deref(), Some(parent.id.as_str()));

    // The parent was deleted before the call: the delegation still works and the task has no parent.
    r.store.delete_task(&parent.id).unwrap();
    let orphan = ask(&mut r, json!({"cmd": "agent", "op": "task", "agent": mira, "title": "Alone", "parent_task_id": parent.id})).await;
    assert_eq!(orphan["ok"], true, "{orphan}");
    assert_eq!(r.store.get_task(orphan["task_id"].as_str().unwrap()).unwrap().parent_id, None);
    let junk = ask(&mut r, json!({"cmd": "agent", "op": "task", "agent": mira, "title": "Junk", "parent_task_id": "not-an-id"})).await;
    assert_eq!(junk["ok"], true, "{junk}");

    let plain = ask(&mut r, json!({"cmd": "agent", "op": "task", "agent": mira, "title": "Plain"})).await;
    assert_eq!(r.store.get_task(plain["task_id"].as_str().unwrap()).unwrap().parent_id, None);
}

#[tokio::test]
async fn an_agent_proposes_a_new_agent_and_nothing_is_made_until_the_owner_approves() {
    let mut r = rig().await;
    let lead = agent(&r.store, "Lead");
    let reply = ask(&mut r, json!({"cmd": "agent", "op": "propose", "name": "Scout", "role": "Finds sources", "tier": "manager",
        "department": "Research", "soul": "## Rules\nCite sources.", "reportsTo": " lead "})).await;
    assert_eq!((reply["ok"].clone(), reply["cmd"].clone()), (json!(true), json!("agent")));
    let p = &reply["proposal"];
    assert_eq!((p["name"].clone(), p["role"].clone(), p["tier"].clone(), p["reportsTo"].clone()), (json!("Scout"), json!("Finds sources"), json!("manager"), json!(lead)));
    assert_eq!((p["soul"].clone(), p["department"].clone()), (json!("## Rules\nCite sources."), json!("Research")));
    assert!(p["id"].is_string() && p["createdAt"].is_i64());
    assert_eq!(r.store.list_agents().unwrap().len(), 1, "no agent is made");
    let waiting = r.store.list_agent_proposals().unwrap();
    assert_eq!((waiting.len(), waiting[0].soul.as_str()), (1, "## Rules\nCite sources."));
    // The owner approves: the agent has the defaults only.
    let made = r.store.approve_agent_proposal(&waiting[0].id).unwrap();
    assert!(!made.browser && made.model.is_none() && made.folder_grants.is_empty() && made.skill_ids.is_empty());
}

// ADR-181 (S5). A chat of the owner acts as the CEO. The sidecar sets `ceo`. With a CEO agent and room, the agent is made at once.
fn ceo_and_manager(store: &Store) -> (String, String) {
    let ceo = store.create_agent(serde_json::from_value::<NewAgent>(json!({"name": "Prime", "role": "CEO", "tier": "ceo"})).unwrap()).unwrap().id;
    let boss = store
        .create_agent(serde_json::from_value::<NewAgent>(json!({"name": "Boss", "role": "Lead", "tier": "manager", "reportsTo": ceo})).unwrap())
        .unwrap()
        .id;
    (ceo, boss)
}

#[tokio::test]
async fn a_ceo_chat_makes_the_agent_at_once_and_a_plain_call_stays_a_proposal() {
    let mut r = rig().await;
    let (_ceo, boss) = ceo_and_manager(&r.store);
    let made = ask(&mut r, json!({"cmd": "agent", "op": "propose", "name": "Scout", "role": "Finds sources", "soul": "## Rules\nCite sources.", "reportsTo": "boss", "ceo": true})).await;
    assert_eq!(made["ok"], true, "{made}");
    assert!(made.get("proposal").is_none(), "{made}");
    let created = &made["created"];
    assert_eq!((created["name"].clone(), created["reportsTo"].clone(), created["reportsToName"].clone()), (json!("Scout"), json!(boss), json!("Boss")));
    let scout = r.store.get_agent(created["id"].as_str().unwrap()).unwrap();
    assert_eq!(scout.created_by, orbit_store::AgentOrigin::Ceo);
    assert!(!scout.browser && scout.model.is_none() && scout.folder_grants.is_empty() && scout.skill_ids.is_empty());
    assert!(r.store.list_agent_proposals().unwrap().is_empty());

    // Without the flag the same call is a proposal, so a chat that an agent started cannot make an agent.
    let plain = ask(&mut r, json!({"cmd": "agent", "op": "propose", "name": "Ravi", "role": "Checks facts", "reportsTo": "boss"})).await;
    assert_eq!(plain["ok"], true, "{plain}");
    assert!(plain.get("created").is_none() && plain["proposal"]["name"] == "Ravi", "{plain}");
    assert_eq!(r.store.list_agent_proposals().unwrap().len(), 1);
}

#[tokio::test]
async fn a_ceo_chat_with_no_ceo_agent_makes_a_proposal_as_before() {
    let mut r = rig().await;
    agent(&r.store, "Lead");
    let reply = ask(&mut r, json!({"cmd": "agent", "op": "propose", "name": "Scout", "role": "Finds sources", "reportsTo": "lead", "ceo": true})).await;
    assert_eq!(reply["ok"], true, "{reply}");
    assert!(reply.get("created").is_none() && reply["proposal"]["name"] == "Scout", "{reply}");
    assert_eq!(r.store.list_agents().unwrap().len(), 1, "no agent is made");
    assert_eq!(r.store.list_agent_proposals().unwrap().len(), 1);
}

#[tokio::test]
async fn a_ceo_chat_that_breaks_a_rule_makes_nothing_and_no_proposal() {
    let mut r = rig().await;
    ceo_and_manager(&r.store);
    for line in [
        json!({"cmd": "agent", "op": "propose", "name": "Scout", "role": "x", "soul": "The password is hunter2", "reportsTo": "boss", "ceo": true}),
        json!({"cmd": "agent", "op": "propose", "name": "Scout", "role": "x", "ceo": true}),
        json!({"cmd": "agent", "op": "propose", "name": "boss", "role": "x", "reportsTo": "boss", "ceo": true}),
    ] {
        let bad = ask(&mut r, line.clone()).await;
        assert_eq!(bad["ok"], false, "{line}");
    }
    assert_eq!(r.store.list_agents().unwrap().len(), 2);
    assert!(r.store.list_agent_proposals().unwrap().is_empty());
}

#[tokio::test]
async fn a_bad_proposal_gets_a_stable_code_and_makes_nothing() {
    let mut r = rig().await;
    agent(&r.store, "Mira");
    for line in [
        json!({"cmd": "agent", "op": "propose", "role": "x"}),
        json!({"cmd": "agent", "op": "propose", "name": "Scout"}),
        json!({"cmd": "agent", "op": "propose", "name": "Scout", "role": "x", "tier": "ceo"}),
        json!({"cmd": "agent", "op": "propose", "name": "Scout", "role": "x", "reports_to": "Zed"}),
        json!({"cmd": "agent", "op": "propose", "name": "mira", "role": "x"}),
    ] {
        let bad = ask(&mut r, line.clone()).await;
        assert_eq!(bad["ok"], false, "{line}");
        assert!(["BAD_REQUEST", "CONFLICT"].contains(&bad["code"].as_str().unwrap()), "{bad}");
    }
    assert!(r.store.list_agent_proposals().unwrap().is_empty());
    let bad_op = ask(&mut r, json!({"cmd": "agent", "op": "run"})).await;
    assert_eq!(bad_op["message"], "op is list, capacity, task, propose or skill");
}

#[tokio::test]
async fn list_carries_max_runs_and_capacity_names_the_open_tasks_of_the_agent_of_a_task() {
    let mut r = rig().await;
    let mira = agent(&r.store, "Mira");
    let other = agent(&r.store, "Other");
    r.store.update_agent(&mira, serde_json::from_value(json!({"maxRuns": 2})).unwrap()).unwrap();
    let listed = ask(&mut r, json!({"cmd": "agent", "op": "list"})).await;
    let rows = listed["agents"].as_array().unwrap();
    assert_eq!(rows.iter().find(|a| a["id"] == mira).unwrap()["maxRuns"], 2);
    assert_eq!(rows.iter().find(|a| a["id"] == other).unwrap()["maxRuns"], 3);

    let task = |agent: Option<&str>, title: &str| {
        r.store.create_task(serde_json::from_value(json!({"title": title, "agentId": agent})).unwrap()).unwrap().id
    };
    let (a, b, c, done) = (task(Some(&mira), "a"), task(Some(&mira), "b"), task(Some(&mira), "c"), task(Some(&mira), "d"));
    let _elsewhere = task(Some(&other), "e");
    let bare = task(None, "f");
    r.store.update_task(&done, serde_json::from_value(json!({"state": "done"})).unwrap()).unwrap();
    r.store.update_task(&c, serde_json::from_value(json!({"state": "held"})).unwrap()).unwrap();
    r.store.update_agent(&mira, AgentPatch { status: Some(AgentStatus::Paused), ..AgentPatch::default() }).unwrap();

    let got = ask(&mut r, json!({"cmd": "agent", "op": "capacity", "task_id": a})).await;
    assert_eq!(got, json!({"ok": true, "cmd": "agent", "agentId": mira, "agentName": "Mira", "maxRuns": 2, "taskIds": [a, b, c]}), "done left out, paused agent still answers");
    let from_done = ask(&mut r, json!({"cmd": "agent", "op": "capacity", "task_id": done})).await;
    assert_eq!(from_done["taskIds"], json!([a, b, c]), "a terminal task is not listed itself");
    let none = ask(&mut r, json!({"cmd": "agent", "op": "capacity", "task_id": bare})).await;
    assert_eq!(none, json!({"ok": true, "cmd": "agent", "agentId": null, "agentName": null, "maxRuns": 0, "taskIds": []}));
    let gone = ask(&mut r, json!({"cmd": "agent", "op": "capacity", "task_id": "00000000-0000-4000-8000-000000000000"})).await;
    assert_eq!(gone, none);
    assert_eq!(ask(&mut r, json!({"cmd": "agent", "op": "capacity"})).await["code"], "BAD_REQUEST");
    assert!(socket::parse_command(r#"{"cmd":"agent","op":"capacity","task_id":"x","labels":[]}"#).is_err());
}

// ADR-181 (S5b). The CEO makes an own skill at once. Only a chat of the owner (`ceo`), only with a CEO agent.
fn skills_of(r: &Rig) -> Vec<orbit_store::OwnSkill> {
    orbit_store::list_own_skills(&r._dir.path().join("skills"))
}

#[tokio::test]
async fn a_ceo_chat_makes_a_skill_at_once_and_it_carries_the_mark() {
    let mut r = rig().await;
    ceo_and_manager(&r.store);
    let made = ask(&mut r, json!({"cmd": "agent", "op": "skill", "name": "Code review", "role": "How to review a diff", "soul": "# Steps\n1. Read the diff", "ceo": true})).await;
    assert_eq!(made["ok"], true, "{made}");
    assert_eq!((made["skill"]["id"].clone(), made["skill"]["name"].clone()), (json!("own:code-review"), json!("Code review")));
    let skills = skills_of(&r);
    assert_eq!(skills.len(), 1);
    assert!(skills[0].ceo);
}

#[tokio::test]
async fn a_skill_call_without_the_ceo_flag_or_without_a_ceo_agent_is_refused_and_makes_nothing() {
    let mut r = rig().await;
    let plain = ask(&mut r, json!({"cmd": "agent", "op": "skill", "name": "Code review", "soul": "# Steps"})).await;
    assert_eq!((plain["ok"].clone(), plain["code"].clone()), (json!(false), json!("REFUSED")), "{plain}");
    let no_ceo = ask(&mut r, json!({"cmd": "agent", "op": "skill", "name": "Code review", "soul": "# Steps", "ceo": true})).await;
    assert_eq!((no_ceo["ok"].clone(), no_ceo["code"].clone()), (json!(false), json!("REFUSED")), "{no_ceo}");
    ceo_and_manager(&r.store);
    for line in [
        json!({"cmd": "agent", "op": "skill", "soul": "# Steps", "ceo": true}),
        json!({"cmd": "agent", "op": "skill", "name": "Code review", "ceo": true}),
        json!({"cmd": "agent", "op": "skill", "name": "Deploy", "soul": "The password is hunter2", "ceo": true}),
    ] {
        let bad = ask(&mut r, line.clone()).await;
        assert_eq!(bad["ok"], false, "{line}");
    }
    assert!(skills_of(&r).is_empty());
}
