//! The `improve` command of the helper socket (ADR-161). A real store in a temp folder, the real hub and socket. Nothing touches owner data.
use orbit_proxy::{
    api::ApiState,
    computer::{ComputerHub, socket},
};
use orbit_store::{NewAgent, Store};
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


fn agent(store: &Store, name: &str, soul: &str) -> String {
    store.create_agent(serde_json::from_value::<NewAgent>(json!({"name": name, "role": "Writer", "soul": soul})).unwrap()).unwrap().id
}

fn improve(op: &str, extra: Value) -> Value {
    let mut v = json!({"cmd": "improve", "op": op});
    v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    v
}

#[tokio::test]
async fn review_read_and_edit_over_the_socket() {
    let mut r = rig().await;
    let scout = agent(&r.store, "Scout", "Calm.");
    let improver = agent(&r.store, "Improver", "I improve.");
    let task = r.store.create_task(serde_json::from_value(json!({"title": "Brief", "detail": "x", "agentId": scout})).unwrap()).unwrap();
    r.store.update_task(&task.id, serde_json::from_value(json!({"rating": 1})).unwrap()).unwrap();
    let mine = r.store.create_task(serde_json::from_value(json!({"title": "Improve", "agentId": improver})).unwrap()).unwrap();

    let rev = ask(&mut r, improve("review", json!({}))).await;
    let a = rev["agents"].as_array().unwrap().iter().find(|a| a["id"] == scout.as_str()).unwrap();
    assert_eq!((a["tasks"].clone(), a["ratings"].clone(), a["avgRating"].clone(), a["low"][0]["taskId"].as_str()), (json!(1), json!(1), json!(1.0), Some(task.id.as_str())));
    assert_eq!((rev["ok"].clone(), rev["skills"].clone(), rev["recent"].clone()), (json!(true), json!([]), json!([])));

    let read = ask(&mut r, improve("read", json!({"kind": "soul", "target": "scout"}))).await;
    assert_eq!((read["text"].as_str(), read["version"].clone(), read["target"].as_str()), (Some("Calm."), json!(1), Some(scout.as_str())));

    // A small edit waits for review and preserves its run source.
    let small = ask(&mut r, improve("edit", json!({"kind": "soul", "target": "Scout", "text": "Calm.\nCheck dates.", "why": "late dates", "evidence": [task.id], "caller_task_id": mine.id, "source_ref": {"threadId": "improver-chat", "taskRunId": "improver-run"}}))).await;
    assert_eq!((small["ok"].clone(), small["state"].as_str()), (json!(true), Some("proposed")));
    assert_eq!(r.store.get_agent(&scout).unwrap().soul, "Calm.");
    let id = small["id"].as_str().unwrap();
    assert_eq!(r.store.get_improvement(id).unwrap().source_ref.unwrap().task_run_id.as_deref(), Some("improver-run"));
    r.store.approve_improvement(id).unwrap();
    assert_eq!(r.store.get_agent(&scout).unwrap().soul, "Calm.\nCheck dates.");
    // Large: proposes. The camelCase alias works.
    let large = ask(&mut r, improve("edit", json!({"kind": "soul", "target": scout, "text": "Rewrite.", "why": "w", "callerTaskId": mine.id}))).await;
    assert_eq!(large["state"].as_str(), Some("proposed"));
    assert_eq!(r.store.get_agent(&scout).unwrap().soul, "Calm.\nCheck dates.");
    let rev = ask(&mut r, improve("review", json!({}))).await;
    assert_eq!(rev["recent"].as_array().unwrap().len(), 2);
    assert_eq!(rev["recent"][0]["state"], "proposed");
}

#[tokio::test]
async fn self_edit_and_bad_input_are_refused() {
    let mut r = rig().await;
    let improver = agent(&r.store, "Improver", "I improve.");
    let mine = r.store.create_task(serde_json::from_value(json!({"title": "Improve", "agentId": improver})).unwrap()).unwrap();
    let own = ask(&mut r, improve("edit", json!({"kind": "soul", "target": improver, "text": "I improve.\nMore.", "why": "w", "caller_task_id": mine.id}))).await;
    assert_eq!((own["ok"].clone(), own["code"].as_str()), (json!(false), Some("REFUSED")));
    assert_eq!(r.store.get_agent(&improver).unwrap().soul, "I improve.");
    let ro = ask(&mut r, improve("edit", json!({"kind": "skill", "target": "project:x", "text": "a", "why": "w"}))).await;
    assert_eq!(ro["code"].as_str(), Some("REFUSED"));
    let unknown = ask(&mut r, improve("read", json!({"kind": "soul", "target": "nobody"}))).await;
    assert_eq!(unknown["code"].as_str(), Some("BAD_REQUEST"));
    let field = ask(&mut r, improve("edit", json!({"kind": "soul", "target": improver, "text": "x", "why": "w", "mode": "force"}))).await;
    assert_eq!((field["ok"].clone(), field["code"].as_str()), (json!(false), Some("BAD_REQUEST")));
    let op = ask(&mut r, improve("wipe", json!({}))).await;
    assert_eq!(op["code"].as_str(), Some("BAD_REQUEST"));
    assert!(r.store.list_improvements(None, 100).unwrap().is_empty());
}

#[tokio::test]
async fn review_low_holds_rated_low_and_noted_tasks_with_a_note_field() {
    let mut r = rig().await;
    let scout = agent(&r.store, "Scout", "Calm.");
    let mk = |title: &str, patch: Value| {
        let t = r.store.create_task(serde_json::from_value(json!({"title": title, "agentId": scout})).unwrap()).unwrap();
        r.store.update_task(&t.id, serde_json::from_value(patch).unwrap()).unwrap();
    };
    mk("noted", json!({"rating": 4, "ratingNote": "Wrong tone"}));
    mk("bad", json!({"rating": 1}));
    mk("good", json!({"rating": 5}));
    let rev = ask(&mut r, improve("review", json!({}))).await;
    let a = rev["agents"].as_array().unwrap().iter().find(|a| a["id"] == scout.as_str()).unwrap();
    let low: Vec<_> = a["low"].as_array().unwrap().iter().map(|l| (l["title"].clone(), l["rating"].clone(), l["note"].clone())).collect();
    assert_eq!(low, vec![(json!("bad"), json!(1), Value::Null), (json!("noted"), json!(4), json!("Wrong tone"))]);
}
