//! The `app` command of the helper socket (ADR-076). A real store in a temp folder, the real hub and socket. Computer control stays
//! off all through: apps are not computer control. An agent can list, read, create and update (at once) and propose a remove.
use orbit_proxy::{
    api::ApiState,
    computer::{ComputerHub, socket},
};
use orbit_store::{AppKind, NewApp, Store};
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

fn page() -> &'static str {
    "<!doctype html><p>hi</p>"
}

#[tokio::test]
async fn create_and_update_apply_at_once_and_remove_still_waits_for_the_owner() {
    let mut r = rig().await;
    let none = ask(&mut r, json!({"cmd": "app", "op": "list"})).await;
    assert_eq!((none["ok"].clone(), none["apps"].clone(), none["waiting"].clone()), (json!(true), json!([]), json!(0)));

    let made = ask(&mut r, json!({"cmd": "app", "op": "create", "name": "Timer", "description": "A timer.", "html": page(), "can_ask": true})).await;
    assert_eq!(made, json!({"ok": true, "cmd": "app", "applied": true, "id": "timer", "version": 1, "name": "Timer", "kind": "html"}));
    assert!(r.store.list_app_proposals().unwrap().is_empty(), "no proposal");
    assert!(r.store.get_app("timer").unwrap().can_ask);

    let listed = ask(&mut r, json!({"cmd": "app", "op": "list"})).await;
    assert_eq!((listed["apps"][0]["id"].clone(), listed["waiting"].clone()), (json!("timer"), json!(0)));
    assert!(listed["apps"][0].get("html").is_none(), "the list has no page text");
    let read = ask(&mut r, json!({"cmd": "app", "op": "read", "id": "timer"})).await;
    assert_eq!((read["app"]["html"].clone(), read["app"]["name"].clone()), (json!(page()), json!("Timer")));

    let update = ask(&mut r, json!({"cmd": "app", "op": "update", "id": "timer", "name": "Timer 2", "description": "New.", "html": "<p>v2</p>"})).await;
    assert_eq!(update, json!({"ok": true, "cmd": "app", "applied": true, "id": "timer", "version": 2, "name": "Timer 2", "kind": "html"}));
    assert_eq!(r.store.get_app_page("timer").unwrap().html, "<p>v2</p>");
    assert_eq!(r.store.list_app_versions("timer").unwrap().len(), 2);

    let remove = ask(&mut r, json!({"cmd": "app", "op": "remove", "id": "timer"})).await;
    assert_eq!((remove["ok"].clone(), remove["waiting"].clone(), remove["action"].clone()), (json!(true), json!(true), json!("remove")));
    assert!(remove["proposal_id"].is_string());
    assert!(r.store.get_app("timer").is_ok(), "remove changes nothing until the owner approves");
    assert_eq!(r.store.list_app_proposals().unwrap().len(), 1);
}

#[tokio::test]
async fn an_old_waiting_create_proposal_can_still_be_approved() {
    let r = rig().await;
    let p = r
        .store
        .propose_app(orbit_store::NewAppProposal {
            action: orbit_store::ProposalAction::Create,
            app_id: None,
            name: Some("Old".into()),
            description: Some("d".into()),
            html: Some(page().into()),
            can_ask: false,
        })
        .unwrap();
    let app = r.store.approve_app_proposal(&p.id).unwrap().unwrap();
    assert_eq!((app.id.as_str(), app.version), ("old", 1));
    assert_eq!(r.store.list_app_versions("old").unwrap().len(), 1);
}

#[tokio::test]
async fn bad_app_commands_get_a_stable_code_and_change_nothing() {
    let mut r = rig().await;
    let outside = ask(&mut r, json!({"cmd": "app", "op": "create", "name": "X", "description": "d", "html": "<script>fetch('/x')</script>"})).await;
    assert_eq!((outside["ok"].clone(), outside["code"].clone()), (json!(false), json!("REFUSED")));
    assert!(outside["message"].as_str().unwrap().contains("reaches outside"));
    assert!(r.store.list_apps().unwrap().is_empty());
    ask(&mut r, json!({"cmd": "app", "op": "create", "name": "Y", "description": "d", "html": page()})).await;
    let bad_update = ask(&mut r, json!({"cmd": "app", "op": "update", "id": "y", "name": "Y", "description": "d", "html": "<script>fetch(1)</script>"})).await;
    assert_eq!(bad_update["code"], "REFUSED");
    assert_eq!((r.store.get_app("y").unwrap().version, r.store.list_app_versions("y").unwrap().len()), (1, 1));
    let unknown_update = ask(&mut r, json!({"cmd": "app", "op": "update", "id": "gone", "name": "Y", "description": "d", "html": page()})).await;
    assert_eq!(unknown_update["code"], "REFUSED");
    let unknown = ask(&mut r, json!({"cmd": "app", "op": "read", "id": "gone"})).await;
    assert_eq!(unknown["code"], "NOT_FOUND");
    let bad_op = ask(&mut r, json!({"cmd": "app", "op": "run"})).await;
    assert_eq!(bad_op["code"], "BAD_REQUEST");
    let no_id = ask(&mut r, json!({"cmd": "app", "op": "read"})).await;
    assert_eq!(no_id["code"], "BAD_REQUEST");
    let no_name = ask(&mut r, json!({"cmd": "app", "op": "create", "description": "d", "html": page()})).await;
    assert_eq!(no_name["code"], "REFUSED");
    assert!(r.store.list_app_proposals().unwrap().is_empty());
    let made = r.store.create_app(NewApp { name: "A".into(), description: "d".into(), html: page().into(), kind: AppKind::Html, can_ask: false }).unwrap();
    assert_eq!(made.id, "a");
}

// ADR-177. The agent makes Markdown and SVG artifacts through the same command.
#[tokio::test]
async fn an_agent_makes_markdown_and_svg_artifacts_and_a_bad_kind_is_refused() {
    let mut r = rig().await;
    let note = ask(&mut r, json!({"cmd": "app", "op": "create", "name": "Notes", "description": "d", "html": "# Monday\n\n- plan", "kind": "markdown"})).await;
    assert_eq!((note["ok"].clone(), note["applied"].clone(), note["kind"].clone()), (json!(true), json!(true), json!("markdown")));
    let svg = r##"<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4" fill="#369"/></svg>"##;
    let pic = ask(&mut r, json!({"cmd": "app", "op": "create", "name": "Logo", "description": "d", "html": svg, "kind": "svg"})).await;
    assert_eq!(pic["kind"], "svg");

    // No kind means html, as before.
    let page_app = ask(&mut r, json!({"cmd": "app", "op": "create", "name": "Page", "description": "d", "html": page()})).await;
    assert_eq!(page_app["kind"], "html");

    // A kind that the store does not know is refused. An SVG that runs code is refused, and nothing is made.
    let unknown = ask(&mut r, json!({"cmd": "app", "op": "create", "name": "X", "description": "d", "html": "x", "kind": "pdf"})).await;
    assert_eq!(unknown["code"], "BAD_REQUEST");
    let script = ask(&mut r, json!({"cmd": "app", "op": "create", "name": "Bad", "description": "d", "html": "<svg><script>x()</script></svg>", "kind": "svg"})).await;
    assert_eq!(script["code"], "REFUSED");
    assert_eq!(r.store.list_apps().unwrap().len(), 3);

    // An update is checked as the kind of the artifact, and the read says the kind.
    let id = pic["id"].as_str().unwrap().to_owned();
    let bad_update = ask(&mut r, json!({"cmd": "app", "op": "update", "id": id, "name": "Logo", "description": "d", "html": "<svg onload=\"x()\"/>"})).await;
    assert_eq!(bad_update["code"], "REFUSED");
    let read = ask(&mut r, json!({"cmd": "app", "op": "read", "id": id})).await;
    assert_eq!(read["app"]["kind"], "svg");
}

#[tokio::test]
async fn an_app_line_with_an_unknown_field_is_refused() {
    assert!(socket::parse_command(r#"{"cmd":"app","op":"list","runtime_mode":"full"}"#).is_err());
    assert!(socket::parse_command(r#"{"cmd":"app","op":"list"}"#).is_ok());
}
