//! The `remember` command of the helper socket (ADR-085, ADR-086). A real store in a temp folder, the real hub and socket. Computer
//! control stays off all through. An agent queues a fact for review. The store holds the rules: secrets, repeats, forgotten facts, the cap.
use orbit_proxy::{
    api::ApiState,
    computer::{ComputerHub, socket},
};
use orbit_store::{FACTS_MAX, MemoryKind, NewMemoryItem, Store};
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
    c.get_mut()
        .write_all(format!("{line}\n").as_bytes())
        .await
        .unwrap();
}

async fn hear(c: &mut BufReader<UnixStream>) -> Value {
    let mut line = String::new();
    tokio::time::timeout(Duration::from_secs(5), c.read_line(&mut line))
        .await
        .expect("an answer in time")
        .unwrap();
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
    socket::serve(
        hub,
        listener,
        Arc::from("t"),
        std::fs::metadata(&path).unwrap().uid(),
    );
    let mut conn = BufReader::new(UnixStream::connect(&path).await.unwrap());
    say(&mut conn, r#"{"cmd":"hello","token":"t"}"#).await;
    assert_eq!(hear(&mut conn).await["ok"], true);
    Rig {
        store,
        conn,
        _dir: dir,
        _sock: sock,
    }
}

fn remember(text: &str) -> Value {
    json!({"cmd": "remember", "text": text})
}

#[tokio::test]
async fn a_fact_waits_for_review_and_keeps_its_source() {
    let mut r = rig().await;
    let source_ref = json!({"threadId": "chat-1", "environmentId": "machine-1", "title": "Kickoff"});
    let made = ask(&mut r, json!({"cmd": "remember", "text": "  Pine Dental closes on Wednesdays. ", "source": " Chat: Kickoff ", "source_ref": source_ref})).await;
    assert_eq!(made["state"], "proposed");
    assert!(r.store.list_memory().unwrap().is_empty());
    let pending = r.store.list_suggestions().unwrap();
    assert_eq!(pending.len(), 1);
    let kept = r.store.accept_suggestion(made["suggestion_id"].as_str().unwrap()).unwrap();
    assert_eq!((kept.kind, kept.source.as_str()), (MemoryKind::Fact, "Chat: Kickoff"));
    assert_eq!(kept.source_ref, pending[0].source_ref);
    assert_eq!(kept.source_ref.unwrap().thread_id, "chat-1");
}

#[tokio::test]
async fn a_repeat_and_a_forgotten_fact_are_not_saved() {
    let mut r = rig().await;
    let fact: NewMemoryItem = serde_json::from_value(json!({"text": "I live in Osaka.", "kind": "fact"})).unwrap();
    r.store.add_memory(fact).unwrap();
    let out = ask(&mut r, remember("  i LIVE in osaka ")).await;
    assert_eq!(out["state"], "known");

    let proposed = ask(&mut r, remember("I use a Mac mini.")).await;
    let saved = r.store.accept_suggestion(proposed["suggestion_id"].as_str().unwrap()).unwrap();
    r.store.forget_memory(&saved.id).unwrap();
    assert_eq!(ask(&mut r, remember("i use a mac mini")).await["state"], "forgotten");
    assert_eq!(r.store.list_memory().unwrap().len(), 1, "the forgotten fact stayed forgotten");
}

#[tokio::test]
async fn a_secret_is_never_saved() {
    let mut r = rig().await;
    for text in ["My password is hunter2", "use ghp_abcdefghijklmnop1234 for GitHub", "The API key is on the desk"] {
        let out = ask(&mut r, remember(text)).await;
        assert_eq!((out["ok"].clone(), out["state"].clone()), (json!(true), json!("secret")), "{text}");
    }
    assert!(r.store.list_memory().unwrap().is_empty());
}

#[tokio::test]
async fn memory_stops_at_the_most_facts() {
    let mut r = rig().await;
    for i in 0..FACTS_MAX {
        r.store.add_memory(NewMemoryItem { text: format!("Fact number {i} is kept."), kind: None, source: None }).unwrap();
    }
    let full = ask(&mut r, remember("One more fact.")).await;
    assert_eq!((full["ok"].clone(), full["state"].clone()), (json!(true), json!("full")));
    assert_eq!(r.store.list_memory().unwrap().len(), FACTS_MAX);
}

#[tokio::test]
async fn bad_input_gets_a_stable_code_and_no_row() {
    let mut r = rig().await;
    for line in [remember("   "), remember(&"x".repeat(2_001)), json!({"cmd": "remember", "text": "ok", "source": "s".repeat(201)})] {
        let out = ask(&mut r, line).await;
        assert_eq!((out["ok"].clone(), out["code"].clone()), (json!(false), json!("BAD_REQUEST")));
    }
    assert!(r.store.list_memory().unwrap().is_empty());
}

#[tokio::test]
async fn a_remember_line_with_an_unknown_field_is_refused() {
    assert!(socket::parse_command(r#"{"cmd":"remember","text":"a","kind":"fact"}"#).is_err());
    assert!(socket::parse_command(r#"{"cmd":"remember"}"#).is_err());
    assert!(socket::parse_command(r#"{"cmd":"remember","text":"a"}"#).is_ok());
}
