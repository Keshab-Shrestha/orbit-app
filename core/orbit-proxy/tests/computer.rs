//! Computer control, stage 2a (ADR-037): the security tests. A real store in a temp dir, a counting driver that records how many
//! inputs reach it, the hub, the helper socket and the web channel. Nothing here posts input anywhere: the real backend is a dry run
//! and the driver of these tests only counts.
#[path = "common/api_kit.rs"]
mod api_kit;
mod common;

use futures_util::SinkExt;
use orbit_computer::{
    action::Action,
    driver::{AppInfo, Cancel, Driver, DriverError, Effect, FakeDriver, Target, WindowSnapshot},
    session::Answer,
};
use orbit_proxy::{
    api::ApiState,
    computer::{ComputerHub, demo, socket, web},
    native::Limiter,
};
use orbit_store::{ComputerSettingsPatch, Store};
use serde_json::{Value, json};
use std::{
    sync::{
        Arc,
        atomic::{AtomicU32, Ordering},
    },
    time::Duration,
};
use tempfile::TempDir;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{UnixListener, UnixStream},
    sync::mpsc::Receiver,
};
use tokio_tungstenite::tungstenite::Message;

const SCOPE: &str = "com.apple.Notes";
const TEXT_CANARY: &str = "CANARY-typed-text-7731";
const GOAL_CANARY: &str = "CANARY-goal-4410";

/// The demo window driver, with a counter on `act`. In the real hub an input never reaches `act` (the dry run records it).
struct Counting {
    inner: FakeDriver,
    acts: Arc<AtomicU32>,
}

impl Driver for Counting {
    fn generation(&self) -> u64 {
        self.inner.generation()
    }
    fn resolve_app(&mut self, name: &str) -> Option<AppInfo> {
        self.inner.resolve_app(name)
    }
    fn look(&mut self, app: &AppInfo, cancel: &Cancel) -> Result<WindowSnapshot, DriverError> {
        self.inner.look(app, cancel)
    }
    fn act(&mut self, target: &Target, action: &Action, cancel: &Cancel) -> Result<Effect, DriverError> {
        self.acts.fetch_add(1, Ordering::SeqCst);
        self.inner.act(target, action, cancel)
    }
}

struct Rig {
    hub: ComputerHub,
    store: Arc<Store>,
    acts: Arc<AtomicU32>,
    api: ApiState,
    _approver: Receiver<orbit_proxy::computer::hub::HostCard>,
    _dir: TempDir,
}

fn rig(enabled: bool, card_timeout: Duration) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let api = ApiState::open(dir.path());
    let store = api.store().unwrap().clone();
    if enabled {
        store.update_computer_settings(ComputerSettingsPatch { enabled: Some(true), ..Default::default() }).unwrap();
    }
    let acts = Arc::new(AtomicU32::new(0));
    let counter = acts.clone();
    let hub = ComputerHub::custom(
        Arc::new(move || Box::new(Counting { inner: FakeDriver::plain(demo::spec()), acts: counter.clone() })),
        card_timeout,
    );
    hub.attach_store(store.clone());
    let approver = hub.attach_approver();
    Rig { hub, store, acts, api, _approver: approver, _dir: dir }
}

fn apps() -> Vec<String> {
    vec![SCOPE.to_owned()]
}

/// The next frame of this type. Other frames are skipped.
async fn frame_of(rx: &mut Receiver<String>, kind: &str) -> Value {
    loop {
        let text = tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.expect("a frame in time").expect("the channel stays open");
        let v: Value = serde_json::from_str(&text).unwrap();
        if v["type"] == kind {
            return v;
        }
    }
}

/// Start a session and let the owner allow it.
async fn open_session(r: &Rig, rx: &mut Receiver<String>, client: u64) {
    let hub = r.hub.clone();
    let start = tokio::spawn(async move { hub.start("s1", GOAL_CANARY, &apps()).await });
    let card = frame_of(rx, "card").await;
    assert_eq!(card["kind"], "start");
    r.hub.answer(client, card["card_id"].as_str().unwrap(), Answer::Allow).unwrap();
    let out = start.await.unwrap().unwrap();
    assert_eq!(out["started"], true);
    assert_eq!(out["dry_run"], true);
}

fn look() -> Value {
    json!({"kind": "look", "app": "Notes"})
}

fn type_text() -> Value {
    json!({"kind": "type", "element": 1, "text": TEXT_CANARY})
}

// ---------- helper socket ----------

fn bind(dir: &TempDir) -> (UnixListener, std::path::PathBuf) {
    let path = dir.path().join("t.sock");
    (UnixListener::bind(&path).unwrap(), path)
}

fn own_uid(path: &std::path::Path) -> u32 {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(path).unwrap().uid()
}

async fn say(stream: &mut BufReader<UnixStream>, line: &str) {
    stream.get_mut().write_all(format!("{line}\n").as_bytes()).await.unwrap();
}

async fn hear(stream: &mut BufReader<UnixStream>) -> Option<Value> {
    let mut line = String::new();
    let n = tokio::time::timeout(Duration::from_secs(5), stream.read_line(&mut line)).await.expect("an answer in time").unwrap_or(0);
    (n > 0).then(|| serde_json::from_str(&line).unwrap())
}

#[tokio::test]
async fn a_wrong_token_is_refused_and_the_connection_closes() {
    let r = rig(true, Duration::from_secs(1));
    let dir = tempfile::tempdir().unwrap();
    let (listener, path) = bind(&dir);
    let uid = own_uid(&path);
    socket::serve(r.hub.clone(), listener, Arc::from("right-token"), uid);

    for first in [r#"{"cmd":"hello","token":"wrong"}"#, r#"{"cmd":"status"}"#, "not json"] {
        let mut c = BufReader::new(UnixStream::connect(&path).await.unwrap());
        say(&mut c, first).await;
        let answer = hear(&mut c).await.expect("a refusal");
        assert_eq!((answer["ok"].clone(), answer["code"].clone()), (json!(false), json!("BAD_TOKEN")), "{first}");
        assert!(!answer.to_string().contains("right-token"));
        assert!(hear(&mut c).await.is_none(), "the connection is closed after a failed hello");
    }
    let mut c = BufReader::new(UnixStream::connect(&path).await.unwrap());
    say(&mut c, r#"{"cmd":"hello","token":"right-token"}"#).await;
    assert_eq!(hear(&mut c).await.unwrap()["ok"], true);
}

#[tokio::test]
async fn a_peer_with_another_uid_is_dropped_without_an_answer() {
    assert!(socket::uid_ok(Ok(501), 501));
    assert!(!socket::uid_ok(Ok(502), 501));
    assert!(!socket::uid_ok(Err(std::io::Error::other("no credentials")), 501));

    let r = rig(true, Duration::from_secs(1));
    let dir = tempfile::tempdir().unwrap();
    let (listener, path) = bind(&dir);
    let wrong = own_uid(&path) + 1;
    socket::serve(r.hub.clone(), listener, Arc::from("t"), wrong);
    let mut c = UnixStream::connect(&path).await.unwrap();
    let _ = c.write_all(b"{\"cmd\":\"hello\",\"token\":\"t\"}\n").await;
    let mut got = Vec::new();
    let read = tokio::time::timeout(Duration::from_secs(5), c.read_to_end(&mut got)).await.expect("the server closes");
    assert!(got.is_empty(), "no answer for a wrong uid, got {read:?}");
}

#[tokio::test]
async fn with_control_off_only_status_runs() {
    let r = rig(false, Duration::from_secs(1));
    let dir = tempfile::tempdir().unwrap();
    let (listener, path) = bind(&dir);
    socket::serve(r.hub.clone(), listener, Arc::from("t"), own_uid(&path));
    let mut c = BufReader::new(UnixStream::connect(&path).await.unwrap());
    say(&mut c, r#"{"cmd":"hello","token":"t"}"#).await;
    assert_eq!(hear(&mut c).await.unwrap()["ok"], true);

    say(&mut c, r#"{"cmd":"status"}"#).await;
    let status = hear(&mut c).await.unwrap();
    assert_eq!(
        (status["ok"].clone(), status["enabled"].clone(), status["live"].clone(), status["backend"].clone()),
        (json!(true), json!(false), json!(false), json!("dry_run"))
    );
    for line in [
        r#"{"cmd":"start","goal":"g","apps":["com.apple.Notes"],"session_id":"s1"}"#,
        r#"{"cmd":"do","session_id":"s1","action":{"kind":"look","app":"Notes"}}"#,
        r#"{"cmd":"halt","session_id":"s1"}"#,
    ] {
        say(&mut c, line).await;
        let answer = hear(&mut c).await.unwrap();
        assert_eq!((answer["ok"].clone(), answer["code"].clone()), (json!(false), json!("COMPUTER_OFF")), "{line}");
    }
    assert_eq!(r.acts.load(Ordering::SeqCst), 0);
}

// ---------- cards ----------

#[tokio::test]
async fn an_unknown_replayed_or_used_card_id_is_refused() {
    let r = rig(true, Duration::from_secs(5));
    let (client, mut rx) = r.hub.register_client().await;
    assert_eq!(r.hub.answer(client, "00000000000000000000000000000000", Answer::Allow), Err("unknown_card"));
    assert_eq!(r.hub.answer(client, "", Answer::Allow), Err("unknown_card"));
    assert_eq!(r.hub.answer(client, "../../etc", Answer::Allow), Err("unknown_card"));

    let hub = r.hub.clone();
    let start = tokio::spawn(async move { hub.start("s1", "g", &apps()).await });
    let card = frame_of(&mut rx, "card").await;
    let id = card["card_id"].as_str().unwrap().to_owned();
    assert_eq!(id.len(), 32, "128 bits as hex");
    assert!(id.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_eq!(r.hub.answer(client + 1, &id, Answer::Allow), Err("unknown_card"), "another page cannot answer it");
    assert_eq!(r.hub.answer(client, &id, Answer::AllowTask), Err("bad_message"), "a task allow does not exist");
    assert_eq!(r.hub.answer(client, &id, Answer::Allow), Ok(()));
    assert_eq!(r.hub.answer(client, &id, Answer::Allow), Err("unknown_card"), "single use");
    assert_eq!(start.await.unwrap().unwrap()["started"], true);
    assert_eq!(r.hub.answer(client, &id, Answer::Decline), Err("unknown_card"), "a replay after the end");
}

#[tokio::test]
async fn a_card_answered_after_the_timeout_is_refused() {
    let r = rig(true, Duration::from_millis(150));
    let (client, mut rx) = r.hub.register_client().await;
    let hub = r.hub.clone();
    let start = tokio::spawn(async move { hub.start("s1", "g", &apps()).await });
    let card = frame_of(&mut rx, "card").await;
    let id = card["card_id"].as_str().unwrap().to_owned();
    let out = start.await.unwrap().unwrap();
    assert_eq!(
        (out["started"].clone(), out["decision"].clone(), out["code"].clone()),
        (json!(false), json!("no_answer"), json!("NO_ANSWER"))
    );
    assert_eq!(frame_of(&mut rx, "card_closed").await["reason"], "timeout");
    assert_eq!(r.hub.answer(client, &id, Answer::Allow), Err("unknown_card"));
    assert!(r.hub.status().await.get("activeSession").is_none());
}

#[tokio::test]
async fn with_no_page_connected_a_card_is_no_answer_at_once() {
    let r = rig(true, Duration::from_secs(30));
    let out = tokio::time::timeout(Duration::from_secs(2), r.hub.start("s1", "g", &apps())).await.expect("no 30 s wait").unwrap();
    assert_eq!((out["started"].clone(), out["decision"].clone()), (json!(false), json!("no_answer")));
}

// ---------- session gate ----------

#[tokio::test]
async fn do_before_start_is_refused() {
    let r = rig(true, Duration::from_secs(1));
    let err = r.hub.act("s1", &look(), false).await.unwrap_err();
    assert_eq!(err.code, "NO_SESSION");
    let err = r.hub.act("", &look(), false).await.unwrap_err();
    assert_eq!(err.code, "NO_SESSION");

    let (client, mut rx) = r.hub.register_client().await;
    open_session(&r, &mut rx, client).await;
    assert_eq!(r.hub.act("other", &look(), false).await.unwrap_err().code, "NO_SESSION", "another session id");
    assert_eq!(r.hub.act("s1", &look(), false).await.unwrap()["decision"], "allowed");
}

#[tokio::test]
async fn a_declined_start_leaves_no_session() {
    let r = rig(true, Duration::from_secs(5));
    let (client, mut rx) = r.hub.register_client().await;
    let hub = r.hub.clone();
    let start = tokio::spawn(async move { hub.start("s1", "g", &apps()).await });
    let card = frame_of(&mut rx, "card").await;
    r.hub.answer(client, card["card_id"].as_str().unwrap(), Answer::Decline).unwrap();
    assert_eq!(start.await.unwrap().unwrap()["decision"], "owner_declined");
    let out = r.hub.act("s1", &look(), false).await.unwrap();
    assert_eq!((out["decision"].clone(), out["code"].clone()), (json!("denied"), json!("NO_SESSION")));
    assert_eq!(r.acts.load(Ordering::SeqCst), 0);
}

// ---------- no full access, no runtime mode ----------

#[test]
fn no_command_can_set_a_runtime_mode_or_full_access() {
    for field in ["full_access", "fullAccess", "runtime_mode", "runtimeMode", "mode", "approval_mode", "allow_task", "task_allow"] {
        for base in [
            json!({"cmd": "hello", "token": "t"}),
            json!({"cmd": "start", "goal": "g", "apps": ["x"], "session_id": "s"}),
            json!({"cmd": "do", "session_id": "s", "action": {"kind": "look", "app": "Notes"}}),
            json!({"cmd": "halt", "session_id": "s"}),
            json!({"cmd": "status"}),
        ] {
            let mut v = base.clone();
            v[field] = json!(true);
            assert!(socket::parse_command(&v.to_string()).is_err(), "{field} on {}", base["cmd"]);
        }
        let mut action = json!({"kind": "click", "element": 1});
        action[field] = json!(true);
        assert!(Action::parse(&action).is_err(), "{field} inside an action");
        let page = json!({"type": "answer", "card_id": "x", "answer": "allow", field: true});
        assert!(web::parse_message(&page.to_string()).is_err(), "{field} in a page message");
    }
    assert!(web::parse_message(r#"{"type":"answer","card_id":"x","answer":"allow_task"}"#).is_err());
    for file in ["hub.rs", "socket.rs", "web.rs", "mod.rs", "demo.rs"] {
        let text = std::fs::read_to_string(format!("{}/src/computer/{file}", env!("CARGO_MANIFEST_DIR"))).unwrap();
        assert!(!text.contains("set_full_access"), "{file} must not call set_full_access");
    }
}

// ---------- lost channel, halt ----------

#[tokio::test]
async fn a_lost_page_while_a_card_is_open_is_no_answer_and_no_input_reaches_the_driver() {
    let r = rig(true, Duration::from_secs(30));
    let (client, mut rx) = r.hub.register_client().await;
    open_session(&r, &mut rx, client).await;
    assert_eq!(r.hub.act("s1", &look(), false).await.unwrap()["decision"], "allowed");

    let hub = r.hub.clone();
    let typing = tokio::spawn(async move { hub.act("s1", &type_text(), false).await });
    let card = frame_of(&mut rx, "card").await;
    assert_eq!(card["kind"], "action");
    assert_eq!(card["code"], "TYPED_TEXT");
    r.hub.unregister_client(client).await; // the page closes while the card is open
    let out = tokio::time::timeout(Duration::from_secs(5), typing).await.expect("no 30 s wait").unwrap().unwrap();
    assert_eq!(out["decision"], "no_answer");
    assert_eq!(r.acts.load(Ordering::SeqCst), 0, "no input call reached the driver");
    assert!(r.hub.status().await.get("activeSession").is_none(), "the lost page halted the session");
    let after = r.hub.act("s1", &json!({"kind": "click", "element": 2}), false).await.unwrap();
    assert_eq!((after["decision"].clone(), after["code"].clone()), (json!("denied"), json!("HALTED")));
    assert_eq!(r.acts.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_replaced_page_counts_as_a_lost_page() {
    let r = rig(true, Duration::from_secs(30));
    let (first, mut rx) = r.hub.register_client().await;
    open_session(&r, &mut rx, first).await;
    assert!(r.hub.status().await.get("activeSession").is_some());
    let (second, mut rx2) = r.hub.register_client().await;
    assert_ne!(first, second);
    assert_eq!(frame_of(&mut rx2, "halted").await["reason"], "channel_lost");
    assert!(r.hub.status().await.get("activeSession").is_none());
    r.hub.unregister_client(first).await; // the old task ends late: it must not touch the new page
    assert_eq!(r.hub.answer(first, "00000000000000000000000000000000", Answer::Allow), Err("unknown_card"));
}

#[tokio::test]
async fn a_halt_from_the_web_stops_further_actions() {
    let r = rig(true, Duration::from_secs(30));
    let (client, mut rx) = r.hub.register_client().await;
    open_session(&r, &mut rx, client).await;
    assert_eq!(r.hub.act("s1", &look(), false).await.unwrap()["decision"], "allowed");

    let mut limiter = Limiter::default();
    web::page_message(&r.hub, client, r#"{"type":"halt"}"#, &mut limiter).await;
    assert_eq!(frame_of(&mut rx, "halted").await["reason"], "owner");
    for action in [json!({"kind": "click", "element": 2}), look(), type_text()] {
        let out = r.hub.act("s1", &action, false).await.unwrap();
        assert_eq!((out["decision"].clone(), out["code"].clone()), (json!("denied"), json!("HALTED")), "{action}");
    }
    assert_eq!(r.acts.load(Ordering::SeqCst), 0);
    let status = r.hub.status().await;
    assert!(status.get("activeSession").is_none());
}

#[tokio::test]
async fn a_halt_wakes_a_waiting_card_as_no_answer() {
    let r = rig(true, Duration::from_secs(30));
    let (client, mut rx) = r.hub.register_client().await;
    open_session(&r, &mut rx, client).await;
    r.hub.act("s1", &look(), false).await.unwrap();
    let hub = r.hub.clone();
    let typing = tokio::spawn(async move { hub.act("s1", &type_text(), false).await });
    let card = frame_of(&mut rx, "card").await;
    let mut limiter = Limiter::default();
    web::page_message(&r.hub, client, r#"{"type":"halt"}"#, &mut limiter).await;
    let out = tokio::time::timeout(Duration::from_secs(5), typing).await.expect("the halt wakes it").unwrap().unwrap();
    assert_eq!(out["decision"], "no_answer");
    assert_eq!(r.hub.answer(client, card["card_id"].as_str().unwrap(), Answer::Allow), Err("unknown_card"));
    assert_eq!(r.acts.load(Ordering::SeqCst), 0);
}

// ---------- audit ----------

#[tokio::test]
async fn audit_rows_hold_no_typed_text_no_label_and_no_goal() {
    let r = rig(true, Duration::from_secs(30));
    let (client, mut rx) = r.hub.register_client().await;
    open_session(&r, &mut rx, client).await;
    r.hub.act("s1", &look(), false).await.unwrap();
    let hub = r.hub.clone();
    let typing = tokio::spawn(async move { hub.act("s1", &type_text(), false).await });
    let card = frame_of(&mut rx, "card").await;
    assert!(card["summary"].as_str().unwrap().contains(TEXT_CANARY), "the owner sees the text on the card");
    r.hub.answer(client, card["card_id"].as_str().unwrap(), Answer::Allow).unwrap();
    let out = typing.await.unwrap().unwrap();
    assert_eq!(out["decision"], "owner_allowed");
    assert_eq!(r.acts.load(Ordering::SeqCst), 1, "this driver counts the input that the owner allowed");
    tokio::time::sleep(Duration::from_millis(450)).await; // the 400 ms gap between inputs
    r.hub.act("s1", &json!({"kind": "click", "element": 3}), false).await.unwrap(); // Delete: refused, still audited

    let rows = r.store.computer_audit().unwrap();
    assert!(rows.len() >= 4, "start, look, type and the refused click: {rows:?}");
    let text = serde_json::to_string(&rows).unwrap();
    for secret in [TEXT_CANARY, GOAL_CANARY, "Note body", "New Note", "Password", "Delete", "Send"] {
        assert!(!text.contains(secret), "the audit holds `{secret}`");
    }
    assert!(rows.iter().any(|r| r.action_kind == "start" && r.verdict == "owner_allowed"));
    assert!(rows.iter().any(|r| r.action_kind == "click" && r.code == "DELETE_REFUSED"));
    assert!(rows.iter().all(|r| r.app_name.as_deref().is_none_or(|a| a == "Notes")));
}

// ---------- web channel over a real WebSocket ----------

#[tokio::test]
async fn the_web_channel_needs_auth_but_cannot_answer_even_a_known_card() {
    let r = rig(true, Duration::from_secs(10));
    let addr = api_kit::start_with_hub(r.api.clone(), r.hub.clone()).await;
    let origin = format!("http://{addr}");
    let cookie = ("cookie", api_kit::COOKIE);
    let path = web::COMPUTER_PATH;

    assert!(common::ws_connect(addr, path, &[("origin", origin.as_str())]).await.is_err(), "no cookie");
    assert!(common::ws_connect(addr, path, &[cookie]).await.is_err(), "no Origin");
    assert!(common::ws_connect(addr, path, &[cookie, ("origin", "http://evil.test")]).await.is_err(), "a foreign Origin");
    let mut ws = common::ws_connect(addr, path, &[cookie, ("origin", origin.as_str())]).await.expect("cookie and own origin connect");

    let hub = r.hub.clone();
    let start = tokio::spawn(async move { hub.start("s1", "g", &apps()).await });
    let card = loop {
        let Message::Text(t) = common::next(&mut ws).await else { continue };
        let v: Value = serde_json::from_str(t.as_str()).unwrap();
        if v["type"] == "card" {
            break v;
        }
    };
    let id = card["card_id"].as_str().unwrap();
    ws.send(Message::Text(json!({"type": "answer", "card_id": id, "answer": "allow"}).to_string().into())).await.unwrap();
    assert!(!start.is_finished(), "a forged approval cannot start the session");
    ws.send(Message::Text(json!({"type": "answer", "card_id": id, "answer": "allow"}).to_string().into())).await.unwrap();
    let error = loop {
        let Message::Text(t) = common::next(&mut ws).await else { continue };
        let v: Value = serde_json::from_str(t.as_str()).unwrap();
        if v["type"] == "error" {
            break v;
        }
    };
    assert_eq!(error["code"], "bad_message", "the page has no approval command");
    assert!(!start.is_finished());
    ws.send(Message::Text(json!({"type": "halt"}).to_string().into())).await.unwrap();
    assert_eq!(start.await.unwrap().unwrap()["started"], false);
    assert_eq!(r.acts.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn without_a_native_approver_a_connected_page_cannot_open_a_session() {
    let mut r = rig(true, Duration::from_secs(10));
    r._approver.close();
    let (_client, _rx) = r.hub.register_client().await;
    let out = tokio::time::timeout(Duration::from_secs(1), r.hub.start("s1", "g", &apps())).await.unwrap().unwrap();
    assert_eq!(out["started"], false);
    assert_eq!(out["decision"], "no_answer");
    assert_eq!(r.acts.load(Ordering::SeqCst), 0);
}

#[test]
fn no_page_message_can_approve_or_decline() {
    for answer in ["allow", "decline", "allow_task"] {
        assert!(web::parse_message(&json!({"type":"answer", "card_id":"known", "answer":answer}).to_string()).is_err());
    }
    assert!(web::parse_message(r#"{"type":"halt"}"#).is_ok());
}

#[tokio::test]
async fn only_the_native_host_can_answer_the_card_delivered_in_process() {
    let mut r = rig(true, Duration::from_secs(10));
    let (client, mut page) = r.hub.register_client().await;
    let hub = r.hub.clone();
    let start = tokio::spawn(async move { hub.start("native-session", "fixture", &apps()).await });
    let card = r._approver.recv().await.unwrap();
    assert_eq!(card.client, client);
    assert_eq!(card.frame["goal"], "fixture");
    let page_card = frame_of(&mut page, "card").await;
    assert_eq!(page_card["card_id"], card.card_id);
    let mut limiter = Limiter::default();
    web::page_message(&r.hub, client, &json!({"type":"answer", "card_id":card.card_id, "answer":"allow"}).to_string(), &mut limiter).await;
    assert_eq!(frame_of(&mut page, "error").await["code"], "bad_message");
    assert!(!start.is_finished());
    assert!(r.hub.card_pending(client, &card.card_id));
    assert_eq!(r.hub.answer_host(&card, true), Ok(()));
    assert_eq!(start.await.unwrap().unwrap()["started"], true);
    assert_eq!(r.hub.answer_host(&card, true), Err("unknown_card"));
}

// Stage 3 tests speak the helper protocol against fixtures, never the owner's desktop.
fn screen_app(bundle: &str) -> Value {
    json!({"ok":true,"app":{"pid":42,"bundle_id":bundle,"name":"Fixture app"}})
}
fn screen_window() -> Value {
    json!({"ok":true,"result":{"pid":42,"bundle_id":SCOPE,"window_id":7,"elements":[{"id":1,"role":"AXStaticText","label":"fixture window"}],"focused":1}})
}
async fn screen_rig() -> (Rig, u64, Receiver<String>, Receiver<orbit_proxy::computer::screen::Request>) {
    let r = rig(true, Duration::from_secs(5));
    let (screen, mut requests) = orbit_proxy::computer::screen::Screen::channel();
    r.hub.attach_screen(screen);
    let (client, mut rx) = r.hub.register_client().await;
    let hub = r.hub.clone();
    let start = tokio::spawn(async move { hub.start("s1", "read fixture", &apps()).await });
    let arm = requests.recv().await.unwrap();
    assert_eq!(arm.command["cmd"], "arm");
    arm.reply.send(json!({"ok":true,"session_id":"s1","haltReady":true,"permissions":{"accessibility":true,"screenRecording":true}})).unwrap();
    let card = frame_of(&mut rx, "card").await;
    assert_eq!(card["read_only"], true);
    assert_eq!(card["dry_run"], false);
    r.hub.answer(client, card["card_id"].as_str().unwrap(), Answer::Allow).unwrap();
    assert_eq!(start.await.unwrap().unwrap()["started"], true);
    (r, client, rx, requests)
}

#[tokio::test]
async fn read_only_helper_returns_real_fixture_and_refuses_all_input() {
    let (r, _, _, mut requests) = screen_rig().await;
    let hub = r.hub.clone();
    let action = tokio::spawn(async move { hub.act("s1", &look(), false).await });
    let resolve = requests.recv().await.unwrap();
    assert_eq!(resolve.command["cmd"], "resolve");
    resolve.reply.send(screen_app(SCOPE)).unwrap();
    let read = requests.recv().await.unwrap();
    assert_eq!(read.command["cmd"], "look");
    read.reply.send(screen_window()).unwrap();
    let result = action.await.unwrap().unwrap();
    assert_eq!(result["elements"][0]["label"], "fixture window");
    assert_eq!(result["read_only"], true);
    assert_eq!(result["dry_run"], false);
    for action in [json!({"kind":"click","element":1}), json!({"kind":"type","text":"secret"}), json!({"kind":"open","app":"Notes"})] {
        let error = r.hub.act("s1", &action, false).await.unwrap_err();
        assert_eq!(error.code, "READ_ONLY");
    }
    assert!(requests.try_recv().is_err());
    let status = r.hub.status().await;
    assert_eq!(status["backend"], "read_only");
    assert_eq!(status["live"], false);
    let audit = r.store.computer_audit().unwrap();
    assert!(!serde_json::to_string(&audit).unwrap().contains("fixture window"));
}

#[tokio::test]
async fn native_policy_denial_and_scope_decline_do_not_read_the_screen() {
    let (r, client, mut rx, mut requests) = screen_rig().await;
    let hub = r.hub.clone();
    let action = tokio::spawn(async move { hub.act("s1", &json!({"kind":"look","app":"Safari"}), false).await });
    requests.recv().await.unwrap().reply.send(screen_app("com.apple.Safari")).unwrap();
    assert_eq!(action.await.unwrap().unwrap()["decision"], "denied");
    assert!(requests.try_recv().is_err());
    let hub = r.hub.clone();
    let action = tokio::spawn(async move { hub.act("s1", &json!({"kind":"look","app":"TextEdit"}), false).await });
    requests.recv().await.unwrap().reply.send(screen_app("com.apple.TextEdit")).unwrap();
    let card = frame_of(&mut rx, "card").await;
    assert!(requests.try_recv().is_err());
    r.hub.answer(client, card["card_id"].as_str().unwrap(), Answer::Decline).unwrap();
    assert_eq!(action.await.unwrap().unwrap()["decision"], "owner_declined");
    assert!(requests.try_recv().is_err());
}

#[tokio::test]
async fn native_read_never_blocks_halt_and_late_results_are_discarded() {
    let (r, _, _, mut requests) = screen_rig().await;
    let hub = r.hub.clone();
    let action = tokio::spawn(async move { hub.act("s1", &look(), false).await });
    requests.recv().await.unwrap().reply.send(screen_app(SCOPE)).unwrap();
    let read = requests.recv().await.unwrap();
    let halted = tokio::time::timeout(Duration::from_millis(100), r.hub.halt(Some("s1"), "owner")).await.unwrap().unwrap();
    assert_eq!(halted["halted"], true);
    read.reply.send(screen_window()).unwrap();
    let result = action.await.unwrap().unwrap();
    assert_eq!(result["decision"], "denied");
    assert_eq!(result["elements"], json!([]));
}

#[tokio::test]
async fn native_start_requires_verified_hotkey_and_permissions() {
    let r = rig(true, Duration::from_secs(1));
    let (screen, mut requests) = orbit_proxy::computer::screen::Screen::channel();
    r.hub.attach_screen(screen);
    let (_, mut rx) = r.hub.register_client().await;
    let hub = r.hub.clone();
    let start = tokio::spawn(async move { hub.start("s1", "fixture", &apps()).await });
    requests.recv().await.unwrap().reply.send(json!({"ok":true,"session_id":"s1","haltReady":false})).unwrap();
    assert_eq!(start.await.unwrap().unwrap_err().code, "HELPER_NOT_READY");
    while let Ok(frame) = rx.try_recv() {
        assert_ne!(serde_json::from_str::<Value>(&frame).unwrap()["type"], "card");
    }
}

#[tokio::test]
async fn native_unicode_output_stays_under_socket_budget_and_is_marked_partial() {
    let (r, _, _, mut requests) = screen_rig().await;
    let hub = r.hub.clone();
    let action = tokio::spawn(async move { hub.act("s1", &look(), false).await });
    requests.recv().await.unwrap().reply.send(screen_app(SCOPE)).unwrap();
    let mut window = screen_window();
    window["result"]["elements"] = (1..=250).map(|id|json!({"id":id,"role":"AXStaticText","label":"😀".repeat(200)})).collect();
    requests.recv().await.unwrap().reply.send(window).unwrap();
    let result = action.await.unwrap().unwrap();
    assert_eq!(result["truncated"],true);
    assert!(serde_json::to_vec(&result).unwrap().len() < socket::MAX_LINE);
    assert!(!result["elements"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn native_owner_mismatch_discards_content_and_ends_the_session() {
    let (r, _, _, mut requests) = screen_rig().await;
    let hub = r.hub.clone();
    let action = tokio::spawn(async move { hub.act("s1", &look(), false).await });
    requests.recv().await.unwrap().reply.send(screen_app(SCOPE)).unwrap();
    let mut window = screen_window();window["result"]["pid"] = 43.into();
    requests.recv().await.unwrap().reply.send(window).unwrap();
    assert_eq!(action.await.unwrap().unwrap_err().code,"HELPER_PROTOCOL");
    assert!(r.hub.status().await["activeSession"].is_null());
}

#[tokio::test]
async fn screen_learning_records_actions_and_recalls_on_next_start() {
    let (r, client, mut rx, mut requests) = screen_rig().await;
    let hub = r.hub.clone();
    let action = tokio::spawn(async move { hub.act("s1", &look(), false).await });
    requests.recv().await.unwrap().reply.send(screen_app(SCOPE)).unwrap();
    requests.recv().await.unwrap().reply.send(screen_window()).unwrap();
    let looked = action.await.unwrap().unwrap();
    assert_eq!(looked["decision"], "allowed");

    // `learn_from_reply` spawns a short blocking store write; poll briefly until saved under the resolved bundle id.
    let mut found = None;
    for _ in 0..40 {
        if let Ok(Some(entry)) = r.store.get_screen_memory(SCOPE) {
            found = Some(entry);
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let entry = found.expect("look learned window controls");
    assert!(!entry.controls.is_empty());

    r.hub.halt(Some("s1"), "done").await.unwrap();
    let hub2 = r.hub.clone();
    let app_list = apps();
    let start = tokio::spawn(async move { hub2.start("s2", "Quick note", &app_list).await });
    let arm = requests.recv().await.unwrap();
    arm.reply.send(json!({"ok":true,"session_id":"s2","haltReady":true,"permissions":{"accessibility":true,"screenRecording":true}})).unwrap();
    let card = frame_of(&mut rx, "card").await;
    r.hub.answer(client, card["card_id"].as_str().unwrap(), Answer::Allow).unwrap();
    let out = start.await.unwrap().unwrap();
    assert_eq!(out["learned_screen"][0]["appKey"], SCOPE.to_lowercase());
}
