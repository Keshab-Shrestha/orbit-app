//! The `reply_draft` command of the helper socket (ADR-102). A real store in a temp folder, the real hub and socket. Computer
//! control stays off all through. An agent saves a draft that waits for the owner. Nothing is sent. The store holds the rules.
use orbit_proxy::{
    api::ApiState,
    computer::{ComputerHub, socket},
};
use orbit_store::{DRAFT_MAX, MAX_REPLY_DRAFTS, ReplyState, Store};
use serde_json::{Value, json};
use std::{io::Write, os::unix::fs::MetadataExt, sync::{Arc, Mutex}, time::Duration};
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

fn draft(source_ref: &str, text: &str) -> Value {
    json!({"cmd": "reply_draft", "channel": "gmail", "from": "Mira", "message": "Can you move Friday?", "text": text, "source_ref": source_ref})
}

#[tokio::test]
async fn an_agent_saves_a_draft_that_waits_for_the_owner() {
    let mut r = rig().await;
    let made = ask(&mut r, json!({"cmd": "reply_draft", "channel": " gma\u{7}il\n", "from": " Mi\tra ", "message": "  Can you move Friday?  ", "text": "  Friday works.\nBest, K  ", "source_ref": "msg-1"})).await;
    assert_eq!((made["ok"].clone(), made["state"].clone()), (json!(true), json!("saved")), "{made}");
    let drafts = r.store.list_reply_drafts().unwrap();
    assert_eq!(drafts.len(), 1);
    assert_eq!(drafts[0].id, made["draft_id"].as_str().unwrap());
    assert_eq!(
        (drafts[0].channel.as_str(), drafts[0].from.as_deref(), drafts[0].message.as_str(), drafts[0].text.as_str(), drafts[0].state),
        ("gmail", Some("Mira"), "Can you move Friday?", "Friday works.\nBest, K", ReplyState::Proposed),
        "control characters are stripped from channel and from; the draft only waits",
    );
}

#[tokio::test]
async fn the_same_source_gives_one_draft_and_a_dismissed_draft_stays_dismissed() {
    let mut r = rig().await;
    let first = ask(&mut r, draft("msg-1", "First")).await;
    let again = ask(&mut r, draft("msg-1", "Second")).await;
    assert_eq!((again["state"].clone(), again["draft_id"].clone()), (json!("known"), first["draft_id"].clone()));
    r.store.dismiss_reply_draft(first["draft_id"].as_str().unwrap()).unwrap();
    assert_eq!(ask(&mut r, draft("msg-1", "Third")).await["state"], "known");
    let drafts = r.store.list_reply_drafts().unwrap();
    assert_eq!((drafts.len(), drafts[0].state, drafts[0].text.as_str()), (1, ReplyState::Dismissed, "First"));
    assert_eq!(ask(&mut r, draft("msg-2", "Other")).await["state"], "saved");
    // No source_ref: no check, so the same message twice gives two drafts.
    let line = json!({"cmd": "reply_draft", "channel": "gmail", "message": "m", "text": "t"});
    ask(&mut r, line.clone()).await;
    ask(&mut r, line).await;
    assert_eq!(r.store.list_reply_drafts().unwrap().len(), 4);
}

#[tokio::test]
async fn a_long_message_is_cut_and_the_draft_has_its_limit() {
    let mut r = rig().await;
    let long = "é".repeat(1_500);
    let out = ask(&mut r, json!({"cmd": "reply_draft", "channel": "gmail", "message": long, "text": "t".repeat(DRAFT_MAX)})).await;
    assert_eq!(out["state"], "saved", "{out}");
    assert_eq!(r.store.list_reply_drafts().unwrap()[0].message.chars().count(), 1_000);
    let over = ask(&mut r, json!({"cmd": "reply_draft", "channel": "gmail", "message": "m", "text": "t".repeat(DRAFT_MAX + 1)})).await;
    assert_eq!((over["ok"].clone(), over["code"].clone()), (json!(false), json!("BAD_REQUEST")));
    assert!(!over.to_string().contains("tttttttt"), "no draft text in the refusal");
    assert_eq!(r.store.list_reply_drafts().unwrap().len(), 1);
}

#[tokio::test]
async fn bad_input_gets_a_stable_code_and_no_row() {
    let mut r = rig().await;
    let too_long = "c".repeat(41);
    for line in [
        json!({"cmd": "reply_draft", "channel": "  ", "message": "m", "text": "t"}),
        json!({"cmd": "reply_draft", "channel": "\u{7}", "message": "m", "text": "t"}),
        json!({"cmd": "reply_draft", "channel": too_long, "message": "m", "text": "t"}),
        json!({"cmd": "reply_draft", "channel": "gmail", "message": "   ", "text": "t"}),
        json!({"cmd": "reply_draft", "channel": "gmail", "message": "m", "text": "  "}),
        json!({"cmd": "reply_draft", "channel": "gmail", "message": "m", "text": "t", "source_ref": "r".repeat(201)}),
    ] {
        let out = ask(&mut r, line).await;
        assert_eq!((out["ok"].clone(), out["code"].clone()), (json!(false), json!("BAD_REQUEST")), "{out}");
    }
    assert!(r.store.list_reply_drafts().unwrap().is_empty());
}

#[tokio::test]
async fn the_store_stops_at_the_most_drafts_but_a_known_one_still_answers() {
    let mut r = rig().await;
    let keep = ask(&mut r, draft("keep", "a")).await;
    for i in 1..MAX_REPLY_DRAFTS {
        r.store.create_reply_draft(serde_json::from_value(json!({"channel": "c", "message": "m", "text": "t", "sourceRef": format!("s{i}")})).unwrap()).unwrap();
    }
    let full = ask(&mut r, draft("new", "a")).await;
    assert_eq!((full["ok"].clone(), full["state"].clone()), (json!(true), json!("full")));
    assert_eq!(ask(&mut r, draft("keep", "a")).await["draft_id"], keep["draft_id"]);
    assert_eq!(r.store.list_reply_drafts().unwrap().len(), MAX_REPLY_DRAFTS);
}

#[tokio::test]
async fn a_reply_draft_line_with_an_unknown_or_missing_field_is_refused() {
    assert!(socket::parse_command(r#"{"cmd":"reply_draft","channel":"g","message":"m","text":"t","send":true}"#).is_err());
    assert!(socket::parse_command(r#"{"cmd":"reply_draft","channel":"g","message":"m"}"#).is_err());
    assert!(socket::parse_command(r#"{"cmd":"reply_draft","channel":"g","message":"m","text":"t"}"#).is_ok());
}

#[derive(Clone, Default)]
struct Capture(Arc<Mutex<Vec<u8>>>);

impl Write for Capture {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for Capture {
    type Writer = Capture;
    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

#[tokio::test]
async fn no_draft_text_reaches_the_log() {
    let capture = Capture::default();
    let sub = tracing_subscriber::fmt().with_max_level(tracing::Level::TRACE).with_ansi(false).with_writer(capture.clone()).finish();
    tracing::subscriber::set_global_default(sub).expect("this binary sets one global subscriber");
    let mut r = rig().await;
    let (secret_text, secret_message) = ("draft-secret-text-5c1e", "message-secret-text-8d2f");
    ask(&mut r, json!({"cmd": "reply_draft", "channel": "gmail", "message": secret_message, "text": secret_text, "source_ref": "x"})).await;
    ask(&mut r, json!({"cmd": "reply_draft", "channel": "gmail", "message": secret_message, "text": secret_text, "source_ref": "x"})).await;
    ask(&mut r, json!({"cmd": "reply_draft", "channel": "", "message": secret_message, "text": secret_text})).await;
    ask(&mut r, json!({"cmd": "reply_draft", "channel": "gmail", "message": secret_message, "text": secret_text, "extra": 1})).await;
    let log = String::from_utf8_lossy(&capture.0.lock().unwrap()).into_owned();
    assert!(!log.contains(secret_text) && !log.contains(secret_message), "the log holds a draft");
}
